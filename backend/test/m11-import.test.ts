import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type request from 'supertest';
import { sheetImportCommitViewSchema, sheetImportPreviewViewSchema, type SheetImportCommitView, type SheetImportPreviewView } from '@aceva/contracts';
import { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS, previewHeader } from '../src/analysis/rules/sheet-import-rules';
import { IMPORT_AUDIT_ACTION, IMPORT_RUNNING_LOCK } from '../src/analysis/sheet-import.service';
import { JournalService } from '../src/finance/journal.service';
import { parseCsv } from '../src/finance/statement-csv';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER, accountId, approveEntry, closeMonth, pair, postEntry } from './helpers/finance-fixtures';
import { deliverAll } from './helpers/notifications';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 11, task B3c: the CSV import of the spreadsheet, `POST /sheet/import` (preview) and `POST /sheet/import/commit`, through the
 * real endpoints (design 4.6, 4.9 Example B, 5.3, RECONCILIATION A.3, A.4, A.9, A.18, B8, B10). The file comes from outside, so most of this
 * file is about what a hostile or a careless file can and cannot do.
 *
 *   1. Example B end to end: the preview (errors, "12 rows, 4 good rows in 2 entries, 8 rows need fixing"), nothing saved by it, the commit
 *      (exactly two drafts with their source reference, purpose and history note, the audit row without a cell of the file), and one of
 *      the drafts submitted and approved by the Director like any other entry;
 *   2. the commit reads the file again: a month closed between the preview and the commit, an account archived meanwhile, a month closed
 *      in the middle of the commit; a real fault in the middle of a commit still leaves an audit row that says it stopped;
 *   3. two commits of the same file at the same moment create every entry once; an entry already in the books is a duplicate;
 *   4. `submit`: the drafts are submitted like any other (pending approval, the normal approval level, the Owner's notice where it applies);
 *   5. size: a file of 5,000 rows is saved in well under 30 seconds (the real time is printed);
 *   6. what is refused: Excel, zip, binary and other non-CSV content (by its bytes, not its name), the wrong encoding, nothing, two files,
 *      a file in the wrong field, a file over 2 MB (cleanly, in the house shape), more than 5,000 rows;
 *   7. a hostile file: formulas, 10,000-character cells, control and direction characters, quotes, mixed line ends, a byte-order mark, an
 *      injection attempt in a reference: never a 500, never a changed cell, text kept as text and neutralised again on export;
 *   8. money stays exact; the project is found by its code; who may import (the Finance duty only: the Owner, the Director, the CTO, Sales and
 *      a developer get 404, audited).
 *
 * Dates. Every entry of the file is dated in November 2026 unless a test needs another month (October is closed for Example B, September for
 * the re-check test); no test depends on the day it runs. Amounts are made unique per test (the books refuse the same entry twice).
 */
const CTO = 'ACV-0004';
const DEV = 'ACV-0006';
const SALES = 'ACV-0009';
const HEADER = 'ref,date,account,description,debit,credit,project';

let t: TestApp;
let prisma: PrismaClient;
let journal: JournalService;
let financeId = '';
let harbor = '';

// ------------------------------------------------------------------------------------------------------------------- helpers

/** A character from its code (nothing in this file is typed as an escape: the tools that write files turn those into the raw character). */
const ch = (...codes: number[]): string => String.fromCodePoint(...codes);

/** A new amount nobody used before: the books refuse the same entry (date, total, lines) twice, and tests share one database. */
let amountCounter = 0;
const fresh = (): string => `${7000 + ++amountCounter}.${String((amountCounter * 7) % 100).padStart(2, '0')}`;

/** A balanced two-line entry (Dr 5200 office / Cr 1100 bank) of an amount, in the file's format. */
const entryRows = (ref: string, date: string, amount: string, description = `Entry ${ref}`, project = '', debit = '5200', credit = '1100'): string[] => [
  `${ref},${date},${debit},${description},${amount},,${project}`,
  `${ref},${date},${credit},${description},,${amount},${project}`,
];
const csv = (...lines: string[]): string => [HEADER, ...lines].join('\n');

type Content = string | Buffer;
const bytesOf = (content: Content): Buffer => (Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'));
const attach = (req: request.Test, content: Content, name = 'journal.csv', type = 'text/csv'): request.Test => req.attach('file', bytesOf(content), { filename: name, contentType: type });

const previewAs = (who: string, content: Content, name?: string, type?: string) => attach(t.as(who).post(`${API}/sheet/import`), content, name, type);
const commitAs = (who: string, content: Content, options: { submit?: boolean | string; name?: string; type?: string } = {}) => {
  let req = t.as(who).post(`${API}/sheet/import/commit`);
  if (options.submit !== undefined) req = req.field('submit', String(options.submit));
  return attach(req, content, options.name, options.type);
};

const preview = async (content: Content, name?: string): Promise<SheetImportPreviewView> => {
  const r = await previewAs(FINANCE, content, name);
  expect(r.status, JSON.stringify(r.body).slice(0, 500)).toBe(200);
  return sheetImportPreviewViewSchema.parse(r.body);
};
const commit = async (content: Content, options: { submit?: boolean | string; name?: string } = {}): Promise<SheetImportCommitView> => {
  const r = await commitAs(FINANCE, content, options);
  expect(r.status, JSON.stringify(r.body).slice(0, 500)).toBe(201);
  return sheetImportCommitViewSchema.parse(r.body);
};

const entryCount = () => prisma.journalEntry.count();
const importedAudit = () => prisma.auditLog.findMany({ where: { action: IMPORT_AUDIT_ACTION }, orderBy: { occurredAt: 'asc' } });
const byNumber = (number: string) =>
  prisma.journalEntry.findUniqueOrThrow({ where: { number }, include: { lines: { orderBy: { lineNo: 'asc' }, include: { account: { select: { code: true } } } }, events: { orderBy: { createdAt: 'asc' } }, project: { select: { code: true } } } });
const codesOf = (r: SheetImportPreviewView, row: number): string[] => (r.rows.find((x) => x.row === row)?.errors ?? []).map((e) => e.code);
const messagesOf = (r: SheetImportPreviewView, row: number): string[] => (r.rows.find((x) => x.row === row)?.errors ?? []).map((e) => e.message);
const codesOfSkipped = (c: { skipped: SheetImportCommitView['skipped'] }, ref: string): string[] => (c.skipped.find((s) => s.ref === ref)?.errors ?? []).map((e) => e.code);

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  await t.signInAll();
  journal = t.app.get(JournalService);
  financeId = (await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE } })).id;
  harbor = ((await t.as(FINANCE).post(`${API}/finance-projects`).send({ code: 'HARBOR', name: 'Harbor launch' }).expect(201)).body as { id: string }).id;
}, 300000);

afterAll(async () => {
  vi.restoreAllMocks();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ===================================================================================================================== Example B

const EXAMPLE_B = csv(
  'A1,2026-11-18,5300,Internet top-up,15000,,',
  'A1,2026-11-18,1100,Internet top-up,,15000,',
  'A2,2026-11-18,5200,Ads for the Harbor launch,42000,,HARBOR',
  'A2,2026-11-18,2100,Ads for the Harbor launch,,40000,HARBOR',
  'A3,2026-11-19,5999,Team dinner,8000,,',
  'A3,2026-11-19,1100,Team dinner,,8000,',
  'A4,2026-10-15,5200,Stationery,3500,,',
  'A4,2026-10-15,1100,Stationery,,3500,',
  'A5,2026-11-19,5200,Printer paper,"1,250.00",,',
  'A5,2026-11-19,1100,Printer paper,,1250.00,',
  'A6,2026-11-18,5300,Internet top-up,15000,,',
  'A6,2026-11-18,1100,Internet top-up,,15000,',
);

describe('Example B of the design (4.9), end to end', () => {
  let committed: SheetImportCommitView;
  let a1Id = '';
  let a1Number = '';

  beforeAll(async () => {
    await closeMonth(t, '2026-10');
  }, 120000);

  it('the preview lists every problem, in the words of the design, and saves nothing', async () => {
    const entriesBefore = await entryCount();
    const eventsBefore = await prisma.journalEntryEvent.count();
    const auditBefore = await importedAudit();

    const p = await preview(EXAMPLE_B);
    expect(p).toMatchObject({ fileName: 'journal.csv', rowCount: 12, entryCount: 6, goodEntryCount: 2, goodRowCount: 4, errorRowCount: 8 });
    expect(p.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(previewHeader({ rowCount: p.rowCount, entryCount: p.entryCount, goodEntryCount: p.goodEntryCount, goodRowCount: p.goodRowCount, errorRowCount: p.errorRowCount })).toBe('12 rows, 4 good rows in 2 entries, 8 rows need fixing');
    expect(p.rows.map((r) => r.row)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);

    // A1 and A5 are ready (the quoted 1,250.00 is accepted and shown as a plain two-decimal figure)
    for (const row of [2, 3, 10, 11]) expect([row, codesOf(p, row)]).toEqual([row, []]);
    expect(p.rows.find((r) => r.row === 10)).toMatchObject({ ref: 'A5', accountCode: '5200', accountName: 'Office expenses', debit: '1250.00', credit: '', ready: true });
    // A2: unbalanced on both rows
    for (const row of [4, 5]) {
      expect(codesOf(p, row)).toEqual(['unbalanced_entry']);
      expect(messagesOf(p, row)).toEqual(['Entry A2: debits 42,000.00 do not equal credits 40,000.00']);
    }
    // A3: unknown account on row 6, the other line says so
    expect(codesOf(p, 6)).toEqual(['unknown_account']);
    expect(messagesOf(p, 6)).toEqual(['Unknown account 5999']);
    expect(codesOf(p, 7)).toEqual(['other_line_error']);
    expect(messagesOf(p, 7)).toEqual(['Another line of this entry has an error']);
    // A4: October is closed
    for (const row of [8, 9]) {
      expect(codesOf(p, row)).toEqual(['period_closed']);
      expect(messagesOf(p, row)).toEqual(['October 2026 is closed. Ask the Director to reopen it']);
    }
    // A6: the same as A1 in the file
    for (const row of [12, 13]) {
      expect(codesOf(p, row)).toEqual(['duplicate_in_file']);
      expect(messagesOf(p, row)).toEqual(['Same as entry A1 in this file (rows 2 to 3)']);
    }
    expect(p.entries).toEqual([
      { ref: 'A1', rows: [2, 3], total: '15000.00', ready: true },
      { ref: 'A2', rows: [4, 5], total: '42000.00', ready: false },
      { ref: 'A3', rows: [6, 7], total: '8000.00', ready: false },
      { ref: 'A4', rows: [8, 9], total: '3500.00', ready: false },
      { ref: 'A5', rows: [10, 11], total: '1250.00', ready: true },
      { ref: 'A6', rows: [12, 13], total: '15000.00', ready: false },
    ]);

    // nothing was saved: no entry, no history, no audit row
    expect(await entryCount()).toBe(entriesBefore);
    expect(await prisma.journalEntryEvent.count()).toBe(eventsBefore);
    expect(await importedAudit()).toHaveLength(auditBefore.length);
    expect(await prisma.journalEntry.count({ where: { purpose: { startsWith: 'sheet:' } } })).toBe(0);
  });

  it('the answers are never kept by a browser or a proxy', async () => {
    const r = await previewAs(FINANCE, EXAMPLE_B);
    expect(r.headers['cache-control']).toBe('private, no-store');
    const c = await commitAs(FINANCE, csv(...entryRows('NC', '2026-11-12', fresh())));
    expect(c.headers['cache-control']).toBe('private, no-store');
  });

  it('the commit saves exactly two drafts (A1 and A5) and lists the four others as skipped', async () => {
    const before = await entryCount();
    const batchesBefore = (await importedAudit()).length;
    const r = await commitAs(FINANCE, EXAMPLE_B);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    committed = sheetImportCommitViewSchema.parse(r.body);

    expect(committed.submitted).toBe(false);
    expect(committed.created.map((c) => c.ref)).toEqual(['A1', 'A5']);
    expect(committed.created.every((c) => /^JE-\d{4}-\d{4}$/.test(c.number))).toBe(true);
    expect(committed.skipped.map((s) => s.ref)).toEqual(['A2', 'A3', 'A4', 'A6']);
    expect(codesOfSkipped(committed, 'A2')).toEqual(['unbalanced_entry']);
    expect(codesOfSkipped(committed, 'A3')).toEqual(['unknown_account']);
    expect(codesOfSkipped(committed, 'A4')).toEqual(['period_closed']);
    expect(codesOfSkipped(committed, 'A6')).toEqual(['duplicate_in_file']);
    expect(await entryCount()).toBe(before + 2);
    expect((await importedAudit()).length).toBe(batchesBefore + 1);
    a1Id = committed.created[0].id;
    a1Number = committed.created[0].number;
  });

  it('each draft has its source reference, purpose, maker, lines and history note', async () => {
    const [a1, a5] = await Promise.all(committed.created.map((c) => byNumber(c.number)));
    for (const [e, ref] of [[a1, 'A1'], [a5, 'A5']] as const) {
      expect(e.status).toBe('draft');
      expect(e.source).toBe('manual');
      expect(e.sourceRef).toBe(`import:${committed.batchId}`);
      expect(e.purpose).toBe(`sheet:${ref}`);
      expect(e.makerId).toBe(financeId);
      expect(e.currency).toBe('PKR');
      expect(e.exchangeRate.toString()).toBe('1');
      expect(e.reversalOfId).toBeNull();
      expect(e.correctsId).toBeNull();
      expect(e.submittedAt).toBeNull();
      expect(e.postedAt).toBeNull();
    }
    expect(a1.description).toBe('Internet top-up');
    expect(a1.entryDate.toISOString().slice(0, 10)).toBe('2026-11-18');
    expect(a1.totalBase.toString()).toBe('15000');
    expect(a1.lines.map((l) => [l.account.code, l.debit.toFixed(2), l.credit.toFixed(2), l.baseDebit.toFixed(2), l.baseCredit.toFixed(2)])).toEqual([
      ['5300', '15000.00', '0.00', '15000.00', '0.00'],
      ['1100', '0.00', '15000.00', '0.00', '15000.00'],
    ]);
    expect(a5.description).toBe('Printer paper');
    expect(a5.entryDate.toISOString().slice(0, 10)).toBe('2026-11-19');
    expect(a5.lines.map((l) => [l.account.code, l.debit.toFixed(2), l.credit.toFixed(2)])).toEqual([
      ['5200', '1250.00', '0.00'],
      ['1100', '0.00', '1250.00'],
    ]);
    // the history: one "created" event with the note, nothing else
    expect(a1.events.map((x) => x.action)).toEqual(['created']);
    expect(a1.events[0].note).toBe(`Imported from journal.csv (batch ${committed.batchId})`);
    expect(a1.events[0].actorId).toBe(financeId);
    // the normal audit row of a created entry
    const created = await prisma.auditLog.findMany({ where: { action: 'finance.entry.created', targetId: { in: [a1.number, a5.number] } } });
    expect(created).toHaveLength(2);
    // nothing of the four skipped entries exists
    expect(await prisma.journalEntry.count({ where: { sourceRef: `import:${committed.batchId}` } })).toBe(2);
  });

  it('the audit row names the file, its hash, the counts, the numbers and the skipped references, and no cell of the file', async () => {
    const rows = await prisma.auditLog.findMany({ where: { action: IMPORT_AUDIT_ACTION, targetId: `batch:${committed.batchId}` }, include: { actor: { select: { empId: true } } } });
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.actor?.empId).toBe(FINANCE);
    expect(row.targetType).toBe('sheet_import');
    expect(row.outcome).toBe('success');
    const p = await preview(EXAMPLE_B);
    expect(row.details).toEqual({
      fileName: 'journal.csv',
      sha256: p.sha256,
      rows: 12,
      entries: 6,
      created: committed.created.map((c) => c.number),
      createdCount: 2,
      skipped: ['A2', 'A3', 'A4', 'A6'],
      skippedCount: 4,
      submit: false,
    });
    const text = JSON.stringify(row.details);
    for (const cell of ['Internet top-up', 'Printer paper', 'Ads for', 'Team dinner', 'Stationery', '15000', '1250', '42000', '5300', '5200', '1100', '2100', 'HARBOR', '2026-11']) expect(text).not.toContain(cell);
  });

  it('the same file again: A1 and A5 are now duplicates of the drafts, so nothing can be saved (409 nothing_to_save)', async () => {
    const before = await entryCount();
    const p = await preview(EXAMPLE_B);
    expect(p.goodEntryCount).toBe(0);
    expect(codesOf(p, 2)).toEqual(['duplicate_of_existing']);
    expect(messagesOf(p, 2)[0]).toBe(`Same as ${committed.created[0].number} (draft 18 Nov 2026, 15,000.00)`);
    const r = await commitAs(FINANCE, EXAMPLE_B);
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ statusCode: 409, code: 'nothing_to_save' });
    expect((r.body.skipped as Array<{ ref: string }>).map((s) => s.ref)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6']);
    expect(await entryCount()).toBe(before);
  });

  it('the draft is an ordinary draft: Finance submits it, the Director approves it, and the books move by the imported amounts', async () => {
    expect((await t.as(DIRECTOR).post(`${API}/journal-entries/${a1Id}/approve`).send({})).status).toBeGreaterThanOrEqual(400); // a draft is not approvable
    await t.as(FINANCE).post(`${API}/journal-entries/${a1Id}/submit`).expect(200);
    await approveEntry(t, a1Id, DIRECTOR);
    const e = await byNumber(a1Number);
    expect(e.status).toBe('posted');
    expect(e.makerId).toBe(financeId);
    expect(e.approvedBy).not.toBe(financeId);
    // an entry that is posted is a duplicate of the file too, in the words of the design
    const p = await preview(EXAMPLE_B);
    expect(messagesOf(p, 2)[0]).toBe(`Same as ${a1Number} (posted 18 Nov 2026, 15,000.00)`);
  });
});

// ===================================================================================================================== the commit reads the file again

describe('the commit checks the file again against the books as they are now', () => {
  it('a month closed between the preview and the commit: that entry is skipped, the rest is saved', async () => {
    const file = csv(...entryRows('S1', '2026-09-10', fresh(), 'September rent'), ...entryRows('S2', '2026-11-20', fresh(), 'November rent'));
    const p = await preview(file);
    expect(p).toMatchObject({ goodEntryCount: 2, goodRowCount: 4 }); // both fine at the preview
    await closeMonth(t, '2026-09');
    const c = await commit(file);
    expect(c.created.map((x) => x.ref)).toEqual(['S2']);
    expect(c.skipped.map((x) => x.ref)).toEqual(['S1']);
    expect(c.skipped[0].errors).toEqual([{ code: 'period_closed', message: 'September 2026 is closed. Ask the Director to reopen it' }]);
    expect(await prisma.journalEntry.count({ where: { sourceRef: `import:${c.batchId}`, purpose: 'sheet:S1' } })).toBe(0);
  });

  it('when nothing is left that can be saved, the answer is 409 nothing_to_save with the reasons, and no audit row', async () => {
    const before = await entryCount();
    const batches = (await importedAudit()).length;
    const r = await commitAs(FINANCE, csv(...entryRows('S1', '2026-09-11', fresh())));
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ statusCode: 409, code: 'nothing_to_save', skipped: [{ ref: 'S1', errors: [{ code: 'period_closed', message: 'September 2026 is closed. Ask the Director to reopen it' }] }] });
    expect(await entryCount()).toBe(before);
    expect((await importedAudit()).length).toBe(batches);
  });

  it('an account archived between the preview and the commit: that entry is skipped, the others are saved', async () => {
    const file = csv(...entryRows('R1', '2026-11-13', fresh(), 'Printer repair', '', '5300', '1100'), ...entryRows('R2', '2026-11-13', fresh(), 'Paper', '', '5200', '1100'));
    expect((await preview(file)).goodEntryCount).toBe(2);
    const software = await prisma.ledgerAccount.findUniqueOrThrow({ where: { code: '5300' } });
    await prisma.ledgerAccount.update({ where: { id: software.id }, data: { archivedAt: new Date() } });
    try {
      const c = await commit(file);
      expect(c.created.map((x) => x.ref)).toEqual(['R2']);
      expect(c.skipped).toEqual([{ ref: 'R1', errors: [{ code: 'account_archived', message: 'Account 5300 is archived' }] }]);
    } finally {
      await prisma.ledgerAccount.update({ where: { id: software.id }, data: { archivedAt: null } });
    }
  });

  it('a month that closes in the MIDDLE of the commit: that entry is skipped (not a failed commit), the entries before and after are saved', async () => {
    const file = csv(...entryRows('M1', '2026-11-14', fresh(), 'First'), ...entryRows('M2', '2026-06-10', fresh(), 'In June'), ...entryRows('M3', '2026-11-14', fresh(), 'Third'));
    expect((await preview(file)).goodEntryCount).toBe(3);
    const real = journal.createDraftTx.bind(journal);
    // June 2026 is closed (the way the database wants it: with its "close approved" event, in one transaction) at the moment the June entry
    // is about to be saved, after the file was read and found good. The period events are insert-only, so June stays closed for the rest
    // of this file.
    const closeJune = () =>
      prisma.$transaction(async (tx) => {
        await tx.financePeriod.create({ data: { month: '2026-06', status: 'open' } });
        await tx.financePeriodEvent.create({ data: { month: '2026-06', action: 'close_approved', actorId: financeId } });
        await tx.financePeriod.update({ where: { month: '2026-06' }, data: { status: 'closed' } });
      });
    let closed = false;
    const spy = vi.spyOn(journal, 'createDraftTx').mockImplementation(async (tx, input, ctx) => {
      if (input.date === '2026-06-10' && !closed) {
        closed = true;
        await closeJune();
      }
      return real(tx, input, ctx);
    });
    try {
      const c = await commit(file);
      expect(c.created.map((x) => x.ref)).toEqual(['M1', 'M3']);
      expect(c.skipped).toEqual([{ ref: 'M2', errors: [{ code: 'period_closed', message: 'June 2026 is closed. Ask the Director to reopen it' }] }]);
      expect(await prisma.journalEntry.count({ where: { sourceRef: `import:${c.batchId}` } })).toBe(2);
      expect(await prisma.journalEntry.count({ where: { sourceRef: `import:${c.batchId}`, purpose: 'sheet:M2' } })).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('a real fault in the middle of a commit: the answer is 500, the drafts already saved stay, and the audit row says the commit stopped', async () => {
    // Six entries; a few are saved at the same time, so WHICH ones are saved before the fault is not fixed. What is fixed: some are saved
    // (the fault is the second call), the answer is 500, the audit row says so, and importing the file again finishes the job once.
    const refs = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'];
    const file = csv(...refs.flatMap((ref, i) => entryRows(ref, '2026-11-15', fresh(), `Fault ${i + 1}`)));
    const real = journal.createDraftTx.bind(journal);
    let calls = 0;
    const spy = vi.spyOn(journal, 'createDraftTx').mockImplementation(async (tx, input, ctx) => {
      calls++;
      if (calls === 2) throw new Error('the database went away');
      return real(tx, input, ctx);
    });
    const batchesBefore = (await importedAudit()).length;
    try {
      const r = await commitAs(FINANCE, file);
      expect(r.status).toBe(500);
      expect(JSON.stringify(r.body)).not.toContain('the database went away');
    } finally {
      spy.mockRestore();
    }
    const batches = await importedAudit();
    expect(batches).toHaveLength(batchesBefore + 1);
    const last = batches[batches.length - 1];
    const saved = await prisma.journalEntry.findMany({ where: { sourceRef: last.targetId!.replace('batch:', 'import:') }, select: { purpose: true } });
    expect(saved.length).toBeGreaterThanOrEqual(1);
    expect(saved.length).toBeLessThan(refs.length);
    expect(last.details).toMatchObject({ createdCount: saved.length, incomplete: true });
    // the file can simply be imported again: what was saved is now a duplicate, the rest is saved, nothing exists twice
    const again = await commit(file);
    const savedRefs = saved.map((s) => s.purpose!.replace('sheet:', '')).sort();
    expect(again.skipped.map((x) => x.ref).sort()).toEqual(savedRefs);
    for (const s of again.skipped) expect(codesOfSkipped(again, s.ref)).toEqual(['duplicate_of_existing']);
    expect([...savedRefs, ...again.created.map((x) => x.ref)].sort()).toEqual(refs);
    expect(await prisma.journalEntry.count({ where: { purpose: { in: refs.map((r) => `sheet:${r}`) } } })).toBe(refs.length);
  });

  it('an entry that was rejected is not "already in the books": it can be imported again', async () => {
    const file = csv(...entryRows('J1', '2026-11-16', fresh(), 'To be rejected'));
    const first = await commit(file, { submit: true });
    await t.as(DIRECTOR).post(`${API}/journal-entries/${first.created[0].id}/reject`).send({ reason: 'Wrong month for this one' }).expect(200);
    const second = await commit(file);
    expect(second.created).toHaveLength(1);
    expect(second.created[0].id).not.toBe(first.created[0].id);
  });
});

// ===================================================================================================================== concurrency

describe('two commits of the same file at the same moment create every entry once', () => {
  it('forty entries, two commits started together: one is saved (201), the other is refused (409), and each entry exists exactly once', async () => {
    const lines: string[] = [];
    for (let i = 1; i <= 40; i++) lines.push(...entryRows(`P${i}`, '2026-11-17', fresh(), `Parallel ${i}`));
    const file = csv(...lines);
    const before = await entryCount();
    const results = await Promise.all([commitAs(FINANCE, file), commitAs(FINANCE, file)]);
    // Review fix F4: only one commit runs at a time, so the second answers 409 `import_running` at once. (If it ever started after the
    // first had finished, it would find every entry already there and answer 409 `nothing_to_save`: still nothing twice.)
    expect(results.map((r) => r.status).sort(), JSON.stringify(results.map((r) => r.body).map((b) => b.code))).toEqual([201, 409]);
    const loser = results.find((r) => r.status === 409)!;
    expect(['import_running', 'nothing_to_save']).toContain(loser.body.code);
    expect(loser.body).toMatchObject({ statusCode: 409 });

    const refs = Array.from({ length: 40 }, (_, i) => `P${i + 1}`);
    const created = results.flatMap((r) => (r.status === 201 ? sheetImportCommitViewSchema.parse(r.body).created.map((c) => c.ref) : []));
    expect(created.slice().sort()).toEqual(refs.slice().sort()); // every entry created, and none twice
    expect(await entryCount()).toBe(before + 40);
    // by content too: the same date, total and lines are never found twice
    const all = await prisma.journalEntry.findMany({ where: { purpose: { in: refs.map((r) => `sheet:${r}`) } }, select: { purpose: true } });
    expect(new Set(all.map((e) => e.purpose)).size).toBe(40);
    expect(all).toHaveLength(40);
    // what one commit did not create, the other did: the skipped of each are duplicates of existing entries
    for (const r of results.filter((x) => x.status === 201)) {
      const view = sheetImportCommitViewSchema.parse(r.body);
      for (const s of view.skipped) expect(s.errors.map((e) => e.code)).toEqual(['duplicate_of_existing']);
    }
  }, 120000);
});

// ===================================================================================================================== submit

describe('submit: true submits each saved draft through the normal submission', () => {
  it('pending approval, the normal approval level, the Owner is told of a large entry and of a capital entry, an event per entry', async () => {
    const small = fresh();
    const file = csv(
      ...entryRows('U1', '2026-11-10', small, 'Small expense'),
      ...entryRows('U2', '2026-11-10', '600000.00', 'Large expense'),
      'U3,2026-11-10,1100,Capital in,20000.00,,',
      'U3,2026-11-10,3100,Capital in,,20000.00,',
    );
    const c = await commit(file, { submit: true });
    expect(c.submitted).toBe(true);
    expect(c.created.map((x) => x.ref)).toEqual(['U1', 'U2', 'U3']);

    // the same entry made by hand, for the approval level to compare with
    const handmade = await t.as(FINANCE).post(`${API}/journal-entries`).send({
      date: '2026-11-10',
      description: 'By hand',
      submit: true,
      lines: [
        { accountId: await accountId(t, '5200'), debit: '12.34' },
        { accountId: await accountId(t, '1100'), credit: '12.34' },
      ],
    });
    expect(handmade.status).toBe(201);
    const handmadeEntry = await prisma.journalEntry.findUniqueOrThrow({ where: { id: (handmade.body as { id: string }).id } });
    expect(handmadeEntry.status).toBe('pending_approval');

    for (const made of c.created) {
      const e = await byNumber(made.number);
      expect(e.status, made.ref).toBe('pending_approval');
      expect(e.requiredLevel, made.ref).toBe(handmadeEntry.requiredLevel);
      expect(e.submittedAt).not.toBeNull();
      expect(e.events.map((x) => x.action)).toEqual(['created', 'submitted']);
      expect(e.events[0].note).toBe(`Imported from journal.csv (batch ${c.batchId})`);
      expect(await prisma.auditLog.count({ where: { action: 'finance.entry.submitted', targetId: made.number } })).toBe(1);
      const events = await prisma.outboxEvent.findMany({ where: { type: 'ledger.entry.submitted', payload: { path: ['entryNumber'], equals: made.number } } });
      expect(events, made.ref).toHaveLength(1);
      expect(JSON.stringify(events[0].payload)).not.toMatch(/\d{4,}\.\d{2}/); // no amounts in events
    }
    const notice = async (ref: string) => (await prisma.auditLog.findMany({ where: { action: 'finance.entry.owner_notified', targetId: c.created.find((x) => x.ref === ref)!.number } })).map((a) => a.details);
    expect(await notice('U1')).toEqual([]);
    expect(await notice('U2')).toEqual([{ notice: 'large_amount' }]);
    expect(await notice('U3')).toEqual([{ notice: 'capital_or_loan' }]);
    expect((await importedAudit()).pop()?.details).toMatchObject({ submit: true, createdCount: 3 });

    // the Director approves them like any other entry (the large one asks to confirm again first)
    for (const made of c.created) await approveEntry(t, made.id, DIRECTOR);
    for (const made of c.created) expect((await byNumber(made.number)).status).toBe('posted');
  });

  it('submit values: "false" and an empty box leave drafts; anything that is not true or false is refused before anything is read', async () => {
    const off = await commit(csv(...entryRows('V1', '2026-11-10', fresh())), { submit: false });
    expect(off.submitted).toBe(false);
    expect((await byNumber(off.created[0].number)).status).toBe('draft');
    const blank = await commit(csv(...entryRows('V2', '2026-11-10', fresh())), { submit: '' });
    expect(blank.submitted).toBe(false);
    const before = await entryCount();
    const bad = await commitAs(FINANCE, csv(...entryRows('V3', '2026-11-10', fresh())), { submit: 'yes' });
    expect(bad.status).toBe(400);
    expect(await entryCount()).toBe(before);
  });
});

// ===================================================================================================================== one notice per import

describe('an import with submit tells each approver once, not once per entry (security review L1)', () => {
  const addressOf = async (empId: string) => (await prisma.employee.findUniqueOrThrow({ where: { empId }, select: { officialEmail: true } })).officialEmail!;
  const submittedEventsOf = async (numbers: string[]) =>
    (await prisma.outboxEvent.findMany({ where: { type: 'ledger.entry.submitted' } })).filter((e) => numbers.includes((e.payload as { entryNumber: string }).entryNumber));
  const noticesOf = async (eventIds: string[]) => {
    const rows = await prisma.notification.findMany({ where: { sourceEventId: { in: eventIds } }, include: { recipient: { select: { empId: true } }, deliveries: true } });
    return rows.sort((a, b) => a.recipient.empId.localeCompare(b.recipient.empId) || a.dedupeKey.localeCompare(b.dedupeKey));
  };

  it('twelve entries, two of them large: one notice and one mail for the Director and one for the Owner; every entry keeps its audit rows, its event and its place in the approval inbox', async () => {
    await deliverAll(t); // whatever the tests above left waiting goes out first
    const lines: string[] = [];
    for (let i = 1; i <= 10; i++) lines.push(...entryRows(`W${i}`, '2026-11-11', fresh(), `Batch notice ${i}`));
    lines.push(...entryRows('W11', '2026-11-11', '610001.00', 'Batch notice large'), ...entryRows('W12', '2026-11-11', '610002.00', 'Batch notice large too'));
    const c = await commit(csv(...lines), { submit: true });
    expect(c.created).toHaveLength(12);
    const numbers = c.created.map((x) => x.number);
    const ref = c.batchId.replace(/-/g, '').slice(0, 12);

    t.mailer.clear();
    await deliverAll(t);

    const events = await submittedEventsOf(numbers);
    expect(events).toHaveLength(12);
    for (const e of events) expect((e.payload as { importRef?: string }).importRef).toBe(ref);

    const notices = await noticesOf(events.map((e) => e.id));
    expect(notices.map((n) => [n.recipient.empId, n.dedupeKey, n.type, n.essential, n.link])).toEqual([
      [OWNER, `ledger.import-owner:${ref}:${OWNER}`, 'approval_waiting', true, '/approvals'],
      [DIRECTOR, `ledger.import:${ref}:${DIRECTOR}`, 'approval_waiting', true, '/approvals'],
    ]);
    for (const n of notices) expect(n.deliveries.map((d) => d.status)).toEqual(['sent']);
    // by the mailbox too: one mail each about this import, and none that names one of its entries in its subject
    for (const [who, subject] of [[DIRECTOR, '[Aceva] Imported journal entries need your approval'], [OWNER, '[Aceva] For your information: imported entries are waiting for the Director']] as const) {
      const to = await addressOf(who);
      expect(t.mailer.sent.filter((m) => m.to === to && m.subject === subject), who).toHaveLength(1);
    }
    expect(t.mailer.sent.filter((m) => numbers.some((n) => m.subject.includes(n)))).toEqual([]);

    // every entry is still on its own: its audit rows, its history and its row in the Director's approval inbox
    for (const number of numbers) expect(await prisma.auditLog.count({ where: { action: 'finance.entry.submitted', targetId: number } }), number).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'finance.entry.owner_notified', targetId: { in: numbers } } })).toBe(2);
    const inbox = (await t.as(DIRECTOR).get(`${API}/approvals`).expect(200)).body as { items: Array<{ id: string; type: string }> };
    const waiting = new Set(inbox.items.filter((i) => i.type === 'journal_entry').map((i) => i.id));
    for (const made of c.created) expect(waiting.has(`journal_entry:${made.id}`), made.number).toBe(true);
  }, 60_000);

  it('a second import is a second notice, and drafts imported without submit tell one by one when they are submitted by hand later', async () => {
    const second = await commit(csv(...entryRows('X1', '2026-11-11', fresh(), 'Second import'), ...entryRows('X2', '2026-11-11', fresh(), 'Second import too')), { submit: true });
    const drafts = await commit(csv(...entryRows('Y1', '2026-11-11', fresh(), 'Left as a draft'), ...entryRows('Y2', '2026-11-11', fresh(), 'Left as a draft too')));
    await deliverAll(t);
    const secondNotices = await noticesOf((await submittedEventsOf(second.created.map((x) => x.number))).map((e) => e.id));
    expect(secondNotices.map((n) => n.dedupeKey)).toEqual([`ledger.import:${second.batchId.replace(/-/g, '').slice(0, 12)}:${DIRECTOR}`]);

    // submitted by hand, days could pass between them: each must be told, or the second would never be heard of
    for (const made of drafts.created) {
      await t.as(FINANCE).post(`${API}/journal-entries/${made.id}/submit`).expect(200);
      await deliverAll(t);
    }
    const events = await submittedEventsOf(drafts.created.map((x) => x.number));
    for (const e of events) expect(e.payload).not.toHaveProperty('importRef');
    const byHand = await noticesOf(events.map((e) => e.id));
    expect(byHand.map((n) => n.title).sort()).toEqual(drafts.created.map((x) => `Journal entry ${x.number} needs your approval`).sort());
    expect(byHand.every((n) => n.recipient.empId === DIRECTOR)).toBe(true);
  }, 60_000);
});

// ===================================================================================================================== size

describe('a file of 5,000 rows', () => {
  it('previews and commits as 2,500 drafts in well under 30 seconds', async () => {
    const lines: string[] = [];
    for (let i = 0; i < IMPORT_MAX_ROWS / 2; i++) {
      const day = String((i % 28) + 1).padStart(2, '0');
      const amount = `${100000 + i}.${String(i % 100).padStart(2, '0')}`;
      lines.push(...entryRows(`B${i + 1}`, `2026-11-${day}`, amount, `Bulk ${i + 1}`));
    }
    const file = csv(...lines);
    expect(lines).toHaveLength(IMPORT_MAX_ROWS);
    expect(Buffer.byteLength(file)).toBeLessThan(IMPORT_MAX_BYTES);

    const t0 = performance.now();
    const p = await preview(file);
    const previewMs = Math.round(performance.now() - t0);
    expect(p).toMatchObject({ rowCount: 5000, entryCount: 2500, goodEntryCount: 2500, goodRowCount: 5000, errorRowCount: 0 });

    const before = await entryCount();
    const t1 = performance.now();
    const c = await commit(file);
    const commitMs = Math.round(performance.now() - t1);
    console.log(`M11 import, 5,000 rows in 2,500 entries: preview ${previewMs} ms, commit ${commitMs} ms`);
    expect(c.created).toHaveLength(2500);
    expect(c.skipped).toHaveLength(0);
    expect(commitMs).toBeLessThan(30_000);
    expect(await entryCount()).toBe(before + 2500);
    expect(await prisma.journalLine.count({ where: { entry: { sourceRef: `import:${c.batchId}` } } })).toBe(5000);

    const audit = (await importedAudit()).pop()!;
    const details = audit.details as { created: string[]; createdCount: number; rows: number };
    expect(details).toMatchObject({ createdCount: 2500, rows: 5000 });
    expect(details.created).toHaveLength(1000); // the audit row names the first 1,000 numbers and counts the rest
  }, 180000);

  it('5,001 rows are refused before anything is read: 400 too_many_rows', async () => {
    const lines: string[] = [];
    for (let i = 0; i < IMPORT_MAX_ROWS + 1; i++) lines.push(`X${i},2026-11-01,5200,x,1,,`);
    const before = await entryCount();
    for (const r of [await previewAs(FINANCE, csv(...lines)), await commitAs(FINANCE, csv(...lines))]) {
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ statusCode: 400, code: 'too_many_rows' });
      expect(r.body.errors).toHaveLength(1);
    }
    expect(await entryCount()).toBe(before);
  });
});

// ===================================================================================================================== what is refused

describe('what is refused, by the content of the upload and never by its name or its declared type', () => {
  const header = 'ref,date,account,description,debit,credit\n';
  const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00]), Buffer.from('[Content_Types].xml xl/workbook.xml xl/worksheets/sheet1.xml'), Buffer.alloc(300, 0x41)]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(100, 0x20)]);
  const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n' + 'x'.repeat(200));
  const oldExcel = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(200, 0x20)]);
  const withNul = Buffer.from(`${header}A1,2026-11-01,5200,x,1,\n${String.fromCharCode(0)}\n`, 'binary');
  const html = Buffer.from('<html><body><table><tr><td>ref</td></tr></table></body></html>');
  const gzip = Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08, 0x00]), Buffer.alloc(60, 0x31)]);

  const cases: Array<[string, Buffer, string, string, string]> = [
    ['an .xlsx (a zip) named .csv with a CSV type', zip, 'books.csv', 'text/csv', 'excel_not_supported'],
    ['an .xlsx named .xlsx', zip, 'books.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'excel_not_supported'],
    ['an old .xls named .csv', oldExcel, 'books.csv', 'text/csv', 'excel_not_supported'],
    ['a file with a NUL byte inside CSV-looking text', withNul, 'books.csv', 'text/csv', 'excel_not_supported'],
    ['a picture named .csv', png, 'books.csv', 'text/csv', 'excel_not_supported'],
    ['a PDF named .csv', pdf, 'books.csv', 'text/csv', 'excel_not_supported'],
    ['a web page named .csv', html, 'books.csv', 'text/csv', 'excel_not_supported'],
    ['a gzip file named .csv', gzip, 'books.csv', 'application/octet-stream', 'excel_not_supported'],
  ];

  it.each(cases)('%s: 400 with the "Save it as CSV (UTF-8)" message, on the preview and on the commit, nothing saved', async (_name, bytes, fileName, type, code) => {
    const before = await entryCount();
    for (const r of [await previewAs(FINANCE, bytes, fileName, type), await commitAs(FINANCE, bytes, { name: fileName, type })]) {
      expect(r.status).toBe(400);
      expect(r.body.statusCode).toBe(400);
      expect(r.body.code).toBe(code);
      expect(r.body.message).toContain('CSV (UTF-8)');
      expect(r.body.errors).toEqual([{ code, message: r.body.message }]);
    }
    expect(await entryCount()).toBe(before);
  });

  it('a CSV that is not UTF-8 (Windows code page text, UTF-16) is refused with a plain message', async () => {
    const cp1252 = Buffer.concat([Buffer.from(`${header}A1,2026-11-01,5200,Caf`), Buffer.from([0xe9]), Buffer.from(',10,\n')]);
    const utf16 = Buffer.from(`${ch(0xfeff)}${header}`, 'utf16le');
    for (const bytes of [cp1252, utf16]) {
      const r = await previewAs(FINANCE, bytes);
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ code: 'not_utf8' });
      expect(r.body.message).toContain('CSV (UTF-8)');
    }
  });

  it('an empty file, a file with only a header, no file, a body that is not multipart: 400 with the right code', async () => {
    const empty = await previewAs(FINANCE, Buffer.alloc(0));
    expect([empty.status, empty.body.code]).toEqual([400, 'empty']);
    const onlyHeader = await previewAs(FINANCE, header);
    expect([onlyHeader.status, onlyHeader.body.code]).toEqual([400, 'empty']);
    const noFile = await t.as(FINANCE).post(`${API}/sheet/import`).field('submit', 'false');
    expect([noFile.status, noFile.body.code]).toEqual([400, 'no_file']);
    expect(noFile.body.errors).toEqual([{ code: 'no_file', message: 'Choose a CSV file to import' }]);
    const json = await t.as(FINANCE).post(`${API}/sheet/import/commit`).send({ rows: [{ ref: 'A1' }] });
    expect([json.status, json.body.code]).toEqual([400, 'no_file']);
    const raw = await t.as(FINANCE).post(`${API}/sheet/import`).set('Content-Type', 'text/csv').send(csv(...entryRows('Z1', '2026-11-01', '5.00')));
    expect([raw.status, raw.body.code]).toEqual([400, 'no_file']);
  });

  it('rows sent as a field are never read: only the file counts', async () => {
    const before = await entryCount();
    const sent = JSON.stringify([{ ref: 'EVIL', date: '2026-11-01', lines: [] }]);
    const r = await attach(t.as(FINANCE).post(`${API}/sheet/import/commit`).field('rows', sent).field('entries', sent), csv(...entryRows('OK1', '2026-11-01', fresh())));
    expect(r.status).toBe(201);
    expect((r.body as SheetImportCommitView).created.map((c) => c.ref)).toEqual(['OK1']);
    expect(await prisma.journalEntry.count({ where: { purpose: 'sheet:EVIL' } })).toBe(0);
    expect(await entryCount()).toBe(before + 1);
  });

  it('two files, or a file in another field: 400 bad_upload, nothing is read', async () => {
    const one = Buffer.from(csv(...entryRows('T1', '2026-11-01', fresh())));
    const before = await entryCount();
    const two = await t.as(FINANCE).post(`${API}/sheet/import/commit`).attach('file', one, 'a.csv').attach('file', one, 'b.csv');
    expect([two.status, two.body.code]).toEqual([400, 'bad_upload']);
    expect(two.body).toMatchObject({ statusCode: 400, message: 'Send one CSV file at a time' });
    const other = await t.as(FINANCE).post(`${API}/sheet/import`).attach('upload', one, 'a.csv');
    expect([other.status, other.body.code]).toEqual([400, 'bad_upload']);
    const both = await t.as(FINANCE).post(`${API}/sheet/import/commit`).attach('file', one, 'a.csv').attach('second', one, 'b.csv');
    expect([both.status, both.body.code]).toEqual([400, 'bad_upload']);
    expect(await entryCount()).toBe(before);
  });

  it('too many fields or a long field value: 400 bad_upload', async () => {
    const one = csv(...entryRows('T2', '2026-11-01', fresh()));
    const manyFields = attach(
      ['a', 'b', 'c', 'd', 'e'].reduce((req, name) => req.field(name, '1'), t.as(FINANCE).post(`${API}/sheet/import/commit`)),
      one,
    );
    expect(((await manyFields).body as { code: string }).code).toBe('bad_upload');
    const longValue = await attach(t.as(FINANCE).post(`${API}/sheet/import/commit`).field('submit', 'x'.repeat(500)), one);
    expect([longValue.status, longValue.body.code]).toEqual([400, 'bad_upload']);
  });

  it('a multipart body that ends too soon: 400, never a 500', async () => {
    const session = (t.as(FINANCE) as unknown as { headers: () => Record<string, string> }).headers();
    const body = `--XBOUND\r\nContent-Disposition: form-data; name="file"; filename="a.csv"\r\nContent-Type: text/csv\r\n\r\nref,date,account,descr`;
    const r = await t.anonymous().post(`${API}/sheet/import`).set(session).set('Content-Type', 'multipart/form-data; boundary=XBOUND').send(body);
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('bad_upload');
    const noBoundary = await t.anonymous().post(`${API}/sheet/import`).set(session).set('Content-Type', 'multipart/form-data').send('hello');
    expect(noBoundary.status).toBe(400);
    expect(noBoundary.body.code).toBe('bad_upload');
  });

  it('exactly 2 MB is accepted by the upload (its rows are then judged one by one)', async () => {
    const start = 'ref,date,account,description,debit,credit\nBIG,2026-11-01,5200,';
    const end = ',10,\n';
    const exact = Buffer.from(start + 'x'.repeat(IMPORT_MAX_BYTES - start.length - end.length) + end);
    expect(exact.length).toBe(IMPORT_MAX_BYTES);
    const r = await previewAs(FINANCE, exact);
    expect(r.status).toBe(200);
    expect(codesOf(sheetImportPreviewViewSchema.parse(r.body), 2)).toContain('text_too_long'); // the cell is far too long; the entry also has a single line
    expect(JSON.stringify(r.body).length).toBeLessThan(5000); // the 2 MB cell is never sent back
  });

  it.each([['one byte over 2 MB', IMPORT_MAX_BYTES + 1], ['3 MB', 3 * 1024 * 1024], ['12 MB', 12 * 1024 * 1024]])('%s: 413 file_too_large in the house shape, on both routes, nothing saved', async (_name, size) => {
    const before = await entryCount();
    const big = Buffer.alloc(size, 0x41);
    for (const r of [await previewAs(FINANCE, big, 'huge.csv'), await commitAs(FINANCE, big, { name: 'huge.csv' })]) {
      expect(r.status).toBe(413);
      expect(r.body).toEqual({ statusCode: 413, code: 'file_too_large', message: 'The file is larger than 2 MB', errors: [{ code: 'file_too_large', message: 'The file is larger than 2 MB' }] });
    }
    expect(await entryCount()).toBe(before);
  });

  it('a large body that is not a file cannot get round the limit: JSON and plain text bodies are not read as files', async () => {
    const before = await entryCount();
    // The server may answer before the whole body has arrived and hang up (the sender then sees a reset): that is a refusal too.
    const answer = async (req: request.Test): Promise<number | 'hung up'> => {
      try {
        return (await req).status;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === 'ECONNRESET' || code === 'EPIPE') return 'hung up';
        throw error;
      }
    };
    const json = await answer(t.as(FINANCE).post(`${API}/sheet/import/commit`).send({ rows: 'x'.repeat(300_000) }));
    expect([400, 413, 'hung up']).toContain(json);
    const text = await answer(t.as(FINANCE).post(`${API}/sheet/import`).set('Content-Type', 'text/csv').send(Buffer.alloc(3 * 1024 * 1024, 0x41)));
    expect([400, 413, 'hung up']).toContain(text);
    const small = await t.as(FINANCE).post(`${API}/sheet/import`).set('Content-Type', 'text/csv').send(csv(...entryRows('Z2', '2026-11-01', '5.00')));
    expect([small.status, small.body.code]).toEqual([400, 'no_file']);
    expect(await entryCount()).toBe(before);
  });

  it('the file name never decides: any extension or declared type is judged by what is in the file', async () => {
    const good = csv(...entryRows('N1', '2026-11-02', fresh()));
    for (const [name, type] of [['journal.txt', 'text/plain'], ['journal', 'application/octet-stream'], ['journal.xlsx', 'application/vnd.ms-excel'], ['JOURNAL.CSV', '']] as const) {
      const r = await previewAs(FINANCE, good, name, type || 'application/octet-stream');
      expect([name, r.status]).toEqual([name, 200]);
      expect((r.body as SheetImportPreviewView).goodEntryCount).toBe(1);
    }
  });
});

// ===================================================================================================================== a hostile file

describe('a hostile file is handled without a 500, and every cell stays what it was typed as', () => {
  const FORMULAS = ['=HYPERLINK("http://evil.example/x","click")', '+1+1', '-2+3', '@SUM(1+1)', `${ch(0x09)}=1+1`];

  it('text that spreadsheets run is saved as text, never evaluated, and neutralised again when the Director exports it', async () => {
    const quoted = (text: string) => `"${text.replace(/"/g, '""')}"`;
    const amounts = FORMULAS.map(() => fresh());
    const lines = FORMULAS.flatMap((text, i) => entryRows(`H${i + 1}`, '2026-11-03', amounts[i], quoted(text)));
    const c = await commit(csv(...lines));
    expect(c.created).toHaveLength(5);
    const stored = await Promise.all(c.created.map((x) => byNumber(x.number)));
    expect(stored.map((e) => e.description)).toEqual(['=HYPERLINK("http://evil.example/x","click")', '+1+1', '-2+3', '@SUM(1+1)', '=1+1']);
    for (const e of stored) expect(e.lines.every((l) => l.description === e.description)).toBe(true);
    // the formula is data: the books are exactly what the amount cells say
    expect(stored.map((e) => e.totalBase.toFixed(2))).toEqual(amounts);

    // export: the Owner and the Director only, after confirming again; a cell that starts with = + - @ gets a leading quote
    await t.stepUp(DIRECTOR);
    const r = await t.as(DIRECTOR).get(`${API}/ledger/rows/export?from=2026-11-03&to=2026-11-03&status=draft`);
    expect(r.status, r.text.slice(0, 300)).toBe(200);
    const all = parseCsv(r.text.charCodeAt(0) === 0xfeff ? r.text.slice(1) : r.text);
    const head = all[1];
    const col = head.indexOf('description');
    expect(col).toBeGreaterThan(-1);
    const mine = all.slice(2).filter((row) => stored.some((e) => e.number === row[head.indexOf('entry')]));
    expect(mine).toHaveLength(10);
    for (const row of mine) expect(/^[=+\-@\t\r]/.test(row[col]), `exported cell ${row[col]}`).toBe(false);
    expect(mine.map((row) => row[col])).toContain("'=HYPERLINK(\"http://evil.example/x\",\"click\")");
    expect(mine.map((row) => row[col])).toContain("'+1+1");
  });

  it('a formula in an amount cell is an error, never a value', async () => {
    const before = await entryCount();
    const rows = ['=1+1', '1e3', '0x10', 'Infinity', 'NaN', '1,25.00', '.5', '1250.555', '-5', 'PKR 5', '1_000', '=cmd|calc!A1', ' ', '5 5'];
    const lines = rows.flatMap((v, i) => [`F${i},2026-11-04,5200,Bad amount,"${v}",,`, `F${i},2026-11-04,1100,Bad amount,,5,`]);
    const p = await preview(csv(...lines));
    expect(p.goodEntryCount).toBe(0);
    for (let i = 0; i < rows.length; i++) {
      const row = 2 + i * 2;
      const codes = codesOf(p, row);
      if (rows[i].trim() === '') expect(codes, rows[i]).toEqual(['no_side']); // an empty debit with a credit on the other line is no side on this line
      else expect(codes, rows[i]).toEqual(['bad_amount']);
    }
    expect((await commitAs(FINANCE, csv(...lines))).status).toBe(409);
    expect(await entryCount()).toBe(before);
  });

  it('10,000-character cells: the entry is refused (text_too_long), the other entries are saved, the answer stays small', async () => {
    const huge = 'x'.repeat(10_000);
    const file = csv(
      ...entryRows('G1', '2026-11-05', fresh(), huge),
      ...entryRows(huge, '2026-11-05', fresh(), 'Reference is huge'),
      ...entryRows('G3', '2026-11-05', fresh(), 'Fine'),
      `G4,2026-11-05,5200,${huge},3,,`,
      `G4,2026-11-05,1100,Fine,,3,`,
    );
    const r = await previewAs(FINANCE, file);
    expect(r.status).toBe(200);
    const p = sheetImportPreviewViewSchema.parse(r.body);
    expect(codesOf(p, 2)).toContain('text_too_long');
    expect(codesOf(p, 4)).toContain('text_too_long');
    expect(p.goodEntryCount).toBe(1);
    expect(p.rows.every((x) => x.description.length <= 300 && x.ref.length <= 60 && x.date.length <= 60)).toBe(true);
    expect(JSON.stringify(r.body).length).toBeLessThan(50_000);
    const c = await commit(file);
    expect(c.created.map((x) => x.ref)).toEqual(['G3']);
    expect(c.skipped).toHaveLength(3);
    expect(c.skipped.map((x) => x.ref)).toEqual(['G1', 'x'.repeat(60), 'G4']); // the huge reference is shown cut to 60 characters
    for (const s of c.skipped) expect(s.errors.map((e) => e.code)).toContain('text_too_long');
    expect(JSON.stringify(c).length).toBeLessThan(50_000);
    // the audit row names the references (cut to 60 characters) and never the 10,000-character cells
    const auditText = JSON.stringify((await importedAudit()).pop()!.details);
    expect(auditText).not.toContain('x'.repeat(61));
    expect(auditText.length).toBeLessThan(1000);
  });

  it('control characters, line and paragraph separators and direction marks never reach the books', async () => {
    const dirty = `a${ch(0x07)}b${ch(0x85)}c${ch(0x2028)}d${ch(0x2029)}e${ch(0x202e)}f${ch(0x202a)}g${ch(0x2066)}h${ch(0x0b)}i${ch(0x7f)}j`;
    const file = csv(...entryRows('C1', '2026-11-06', fresh(), `"${dirty}"`));
    const c = await commit(file);
    const e = await byNumber(c.created[0].number);
    const text = e.description;
    for (const code of [0x07, 0x85, 0x2028, 0x2029, 0x202e, 0x202a, 0x2066, 0x0b, 0x7f]) expect(text.includes(ch(code)), `U+${code.toString(16)}`).toBe(false);
    expect(text.replace(/\s+/g, '')).toBe('abcdefghij');
  });

  it('Urdu text and an emoji are kept as typed; quotes, commas and line breaks inside quotes become one clean text', async () => {
    const urdu = ch(0x0627, 0x0646, 0x0679, 0x0631, 0x0646, 0x06cc, 0x0679);
    const smile = ch(0x1f600);
    const file = csv(
      ...entryRows('Q1', '2026-11-06', fresh(), `"${urdu} ${smile}"`),
      ...entryRows('Q2', '2026-11-06', fresh(), '"He said ""hello"", twice, with a comma"'),
      ...entryRows('Q3', '2026-11-06', fresh(), '"line one\nline two\r\nline three"'),
    );
    const c = await commit(file);
    const stored = await Promise.all(c.created.map((x) => byNumber(x.number)));
    expect(stored[0].description).toBe(`${urdu} ${smile}`);
    expect(stored[1].description).toBe('He said "hello", twice, with a comma');
    expect(stored[2].description).toBe('line one line two line three');
  });

  it('line ends of every kind, a byte-order mark, blank rows and a missing last line end are all read, with true spreadsheet row numbers', async () => {
    const a = fresh();
    const b = fresh();
    const mixed = `${ch(0xfeff)}${HEADER}\r\nL1,2026-11-07,5200,Mixed,${a},,\nL1,2026-11-07,1100,Mixed,,${a},\r\n\r\n\nL2,2026-11-07,5200,Mixed,${b},,\rL2,2026-11-07,1100,Mixed,,${b},`;
    const p = await preview(mixed);
    expect(p).toMatchObject({ rowCount: 4, goodEntryCount: 2 });
    expect(p.rows.map((x) => x.row)).toEqual([2, 3, 6, 7]); // the blank rows 4 and 5 still count
    expect((await commit(mixed)).created.map((x) => x.ref)).toEqual(['L1', 'L2']);
  });

  it('a reference that looks like SQL is only a reference: the books are intact and the entry is saved', async () => {
    const ref = "x'); DROP TABLE journal_entries;--";
    const before = await entryCount();
    const c = await commit(csv(...entryRows(`"${ref}"`, '2026-11-07', fresh(), '<script>alert(1)</script>')));
    expect(c.created.map((x) => x.ref)).toEqual([ref]);
    const e = await byNumber(c.created[0].number);
    expect(e.purpose).toBe(`sheet:${ref}`);
    expect(e.description).toBe('<script>alert(1)</script>');
    expect(await entryCount()).toBe(before + 1);
    expect(await prisma.auditLog.count()).toBeGreaterThan(0);
  });

  it('wrong columns, a header that is a formula, a semicolon file, a quote that never closes, a row with a hundred thousand commas: 400 or row errors, never a 500', async () => {
    const hostileFiles: Array<[string, string, number]> = [
      ['an unknown column', 'ref,date,account,description,debit,credit,notes\nA1,2026-11-01,5200,x,1,,\n', 400],
      ['a currency column', 'ref,date,account,description,debit,credit,currency\nA1,2026-11-01,5200,x,1,,USD\n', 400],
      ['a formula as the header', '=cmd|calc!A1,date,account,description,debit,credit\nA1,2026-11-01,5200,x,1,\n', 400],
      ['a prototype key as a column', '__proto__,constructor,account,description,debit,credit\nA1,2026-11-01,5200,x,1,\n', 400],
      ['a semicolon file', 'ref;date;account;description;debit;credit\nA1;2026-11-01;5200;x;1;\n', 400],
      ['a quote that never closes', `${HEADER}\nA1,2026-11-01,5200,"never closed,1,,\nA2,2026-11-01,5200,x,1,,\n`, 400],
      ['a row with a hundred thousand commas', `${HEADER}\nA1,2026-11-01,5200,x,1,,${','.repeat(100_000)}\n`, 200],
      ['a header only of commas', `${','.repeat(2000)}\n1,2,3\n`, 400],
      ['a duplicate column', 'ref,date,account,description,debit,credit,ref\nA1,2026-11-01,5200,x,1,,\n', 400],
      ['dates that are not days', `${HEADER}\nA1,2026-02-30,5200,x,1,,\nA1,0000-00-00,1100,x,,1,\nA2,2026-13-01,5200,x,1,,\nA2,26-11-01,1100,x,,1,\nA3,${'9'.repeat(5000)},5200,x,1,,\n`, 200],
    ];
    const before = await entryCount();
    for (const [name, content, status] of hostileFiles) {
      for (const r of [await previewAs(FINANCE, content), await commitAs(FINANCE, content)]) {
        expect([name, r.status === 500]).toEqual([name, false]);
        if (status === 400) expect([name, r.status]).toEqual([name, 400]);
        if (status === 200 && r.status !== 200) expect([name, r.status, r.body.code]).toEqual([name, 409, 'nothing_to_save']);
      }
    }
    expect(await entryCount()).toBe(before);
  });

  it('5,000 lines of garbage: every row is answered, quickly, nothing is saved', async () => {
    const garbage = csv(...Array.from({ length: 5000 }, (_, i) => `${i},${'?'.repeat(20)},${i},${'!'.repeat(50)},abc,def,ghi`));
    const t0 = performance.now();
    const r = await previewAs(FINANCE, garbage);
    expect(r.status).toBe(200);
    const p = sheetImportPreviewViewSchema.parse(r.body);
    expect(p).toMatchObject({ rowCount: 5000, goodEntryCount: 0, errorRowCount: 5000 });
    expect(performance.now() - t0).toBeLessThan(15_000);
  });

  it('the file name is cleaned: no folder, no control or direction characters, at most 80 characters, in the answer, the note and the audit row', async () => {
    const dirtyName = `..${ch(0x2f)}..${ch(0x2f)}${ch(0x202e)}${'n'.repeat(120)}${ch(0x200b)}.csv`;
    const file = csv(...entryRows('W1', '2026-11-08', fresh()));
    const p = await preview(file, dirtyName);
    expect(Array.from(p.fileName).length).toBeLessThanOrEqual(80);
    expect(p.fileName).not.toMatch(/[/\\]/);
    const c = await commit(csv(...entryRows('W2', '2026-11-08', fresh())), { name: 'C:\\Users\\me\\Desktop\\november books.csv' });
    const e = await byNumber(c.created[0].number);
    expect(e.events[0].note).toBe(`Imported from november books.csv (batch ${c.batchId})`);
    expect((await importedAudit()).pop()!.details).toMatchObject({ fileName: 'november books.csv' });
    const urdu = `${ch(0x0628, 0x0646, 0x06a9)}.csv`;
    expect((await preview(file, urdu)).fileName).toBe(urdu);
  });
});

// ===================================================================================================================== money, projects, accounts

describe('money stays exact, the project is found by its code, the accounts by theirs', () => {
  it('amounts are exact to the paisa: 0.10 + 0.20 = 0.30, quoted thousands, one decimal, leading zeros, the largest amount', async () => {
    const u = fresh();
    const file = csv(
      'E1,2026-11-09,5200,Cents,0.10,,',
      'E1,2026-11-09,5300,Cents,0.20,,',
      'E1,2026-11-09,1100,Cents,,0.30,',
      `E2,2026-11-09,5200,Grouped,"1,234,567.89",,`,
      `E2,2026-11-09,1100,Grouped,,1234567.89,`,
      `E3,2026-11-09,5200,One decimal,${u.replace(/\d\d$/, '5')},,`,
      `E3,2026-11-09,1100,One decimal,,${u.replace(/\d\d$/, '50')},`,
      'E4,2026-11-09,5200,Leading zeros,000123.40,,',
      'E4,2026-11-09,1100,Leading zeros,,123.4,',
      'E5,2026-11-09,5200,Largest,999999999999.99,,',
      'E5,2026-11-09,1100,Largest,,999999999999.99,',
    );
    const p = await preview(file);
    expect(p.goodEntryCount).toBe(5);
    const c = await commit(file);
    const stored = Object.fromEntries(await Promise.all(c.created.map(async (x) => [x.ref, await byNumber(x.number)] as const)));
    expect(stored.E1.totalBase.toFixed(2)).toBe('0.30');
    expect(stored.E1.lines.map((l) => [l.debit.toFixed(2), l.credit.toFixed(2)])).toEqual([['0.10', '0.00'], ['0.20', '0.00'], ['0.00', '0.30']]);
    expect(stored.E2.totalBase.toFixed(2)).toBe('1234567.89');
    expect(stored.E3.lines.map((l) => l.debit.toFixed(2)).join()).toBe(`${u.replace(/\d\d$/, '50')},0.00`);
    expect(stored.E4.lines.map((l) => l.baseDebit.toFixed(2)).join()).toBe('123.40,0.00');
    expect(stored.E5.totalBase.toFixed(2)).toBe('999999999999.99');
    // every stored line keeps its PKR base amount equal to its amount (rate 1), to the paisa, as a decimal string
    for (const e of Object.values(stored)) for (const l of e.lines) expect([l.baseDebit.toFixed(2), l.baseCredit.toFixed(2)]).toEqual([l.debit.toFixed(2), l.credit.toFixed(2)]);
  });

  it('the project is found by its CODE (never by an id), and an unknown or archived project is an error on its rows', async () => {
    const old = await prisma.financeProject.create({ data: { code: 'OLD-WEB', name: 'Old website', archivedAt: new Date() } });
    const file = csv(...entryRows('PJ1', '2026-11-09', fresh(), 'With the project', 'HARBOR'), ...entryRows('PJ2', '2026-11-09', fresh(), 'Unknown', 'NOPE'), ...entryRows('PJ3', '2026-11-09', fresh(), 'By id', harbor), ...entryRows('PJ4', '2026-11-09', fresh(), 'Archived', 'OLD-WEB'));
    const p = await preview(file);
    expect(p.entries.map((e) => [e.ref, e.ready])).toEqual([['PJ1', true], ['PJ2', false], ['PJ3', false], ['PJ4', false]]);
    expect(messagesOf(p, 4)).toEqual(['Project NOPE does not exist or is archived']);
    expect(codesOf(p, 6)).toEqual(['unknown_project']); // an id is not a code
    expect(codesOf(p, 8)).toEqual(['unknown_project']); // an archived project
    const c = await commit(file);
    expect(c.created.map((x) => x.ref)).toEqual(['PJ1']);
    expect((await byNumber(c.created[0].number)).project?.code).toBe('HARBOR');
    expect(await prisma.journalEntry.count({ where: { projectId: old.id } })).toBe(0);
  });

  it('accounts are found by code (never by id), and a USD account is refused with the reason: imports are PKR only', async () => {
    const file = csv(
      ...entryRows('AC1', '2026-11-09', fresh(), 'USD account', '', '5200', '1110'),
      ...entryRows('AC2', '2026-11-09', fresh(), 'Id instead of code', '', await accountId(t, '5200'), '1100'),
      ...entryRows('AC3', '2026-11-09', fresh(), 'Fine'),
    );
    const p = await preview(file);
    expect(codesOf(p, 3)).toEqual(['currency_mismatch']);
    expect(messagesOf(p, 3)[0]).toContain('PKR only');
    expect(codesOf(p, 4)).toEqual(['unknown_account']);
    expect(p.entries.map((e) => e.ready)).toEqual([false, false, true]);
  });

  it('every entry has two lines at least, one date and one project, and a description', async () => {
    const file = csv(
      '1,2026-11-09,5200,One line,5.00,,',
      'M1,2026-11-09,5200,Two dates,6.00,,',
      'M1,2026-11-10,1100,Two dates,,6.00,',
      'M2,2026-11-09,5200,Two projects,6.01,,HARBOR',
      'M2,2026-11-09,1100,Two projects,,6.01,',
      'D1,2026-11-09,5200,,6.02,,',
      'D1,2026-11-09,1100,,,6.02,',
      'B1,2026-11-09,5200,Both sides,6.03,6.03,',
      'B1,2026-11-09,1100,Both sides,,6.03,',
    );
    const p = await preview(file);
    expect(p.goodEntryCount).toBe(0);
    expect(codesOf(p, 2)).toContain('too_few_lines');
    expect(codesOf(p, 3)).toContain('mixed_header');
    expect(codesOf(p, 5)).toContain('mixed_header');
    expect(codesOf(p, 7)).toContain('missing_description');
    expect(codesOf(p, 9)).toContain('both_sides');
  });
});

// ===================================================================================================================== who may import

describe('who may import: the Finance duty only; the others get 404, audited, before a byte of the file is read', () => {
  const file = (ref: string) => csv(...entryRows(ref, '2026-11-11', fresh()));

  it.each([['the Owner', OWNER], ['the Director', DIRECTOR], ['the CTO', CTO], ['Sales', SALES], ['a developer', DEV]])('%s: 404 on the preview and on the commit, nothing is saved', async (_name, who) => {
    const before = await entryCount();
    const deniedBefore = await prisma.auditLog.count({ where: { action: 'access.denied', actor: { empId: who }, reason: 'missing_permission' } });
    const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0]);
    for (const content of [file('NOPE1'), zip]) {
      // a wrong file does not change the answer: the permission is checked first, so the file is never looked at
      const p = await previewAs(who, content);
      expect([who, p.status]).toEqual([who, 404]);
      const c = await commitAs(who, content, { submit: true });
      expect([who, c.status]).toEqual([who, 404]);
      expect(p.body.code ?? 'not_found').not.toBe('excel_not_supported');
    }
    expect(await entryCount()).toBe(before);
    expect(await prisma.auditLog.count({ where: { action: 'access.denied', actor: { empId: who }, reason: 'missing_permission' } })).toBe(deniedBefore + 4);
  });

  it('a person who is not signed in gets 401, and nothing is saved', async () => {
    const before = await entryCount();
    const r = await attach(t.anonymous().post(`${API}/sheet/import/commit`), file('ANON'));
    expect(r.status).toBe(401);
    expect(await entryCount()).toBe(before);
  });

  it('Finance can import: the preview is 200, the commit 201, and the maker of the drafts is Finance', async () => {
    const f = file('FIN1');
    expect((await previewAs(FINANCE, f)).status).toBe(200);
    const c = await commit(f);
    expect((await byNumber(c.created[0].number)).makerId).toBe(financeId);
  });

  it('the Owner and the Director can still read the entries Finance imported (the sheet), and can approve nothing the Finance person did not submit', async () => {
    const c = await commit(csv(...entryRows('SEE1', '2026-11-11', fresh(), 'Visible import')));
    for (const who of [OWNER, DIRECTOR]) {
      const r = await t.as(who).get(`${API}/ledger/rows?from=2026-11-11&to=2026-11-11&status=draft&q=Visible%20import`);
      expect(r.status).toBe(200);
      expect((r.body.items as Array<{ entryNumber: string }>).some((x) => x.entryNumber === c.created[0].number)).toBe(true);
    }
    const approve = await t.as(DIRECTOR).post(`${API}/journal-entries/${c.created[0].id}/approve`).send({});
    expect(approve.status).toBe(409);
  });
});

// ===================================================================================================================== review fix F4

describe('review fix F4: one import commit runs at a time (a second one is refused at once with 409 import_running)', () => {
  const advisoryLocksHeld = async (): Promise<number> => {
    const [row] = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*)::bigint AS n FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
    return Number(row.n);
  };

  it('while another session holds the lock: 409 import_running, nothing read, nothing saved, no audit row; the preview still works; afterwards the commit is saved', async () => {
    const file = csv(...entryRows('L1', '2026-11-12', fresh(), 'Lock test'));
    const before = await entryCount();
    const audits = (await importedAudit()).length;
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${IMPORT_RUNNING_LOCK}::text))`;
        const refused = await commitAs(FINANCE, file);
        expect(refused.status, JSON.stringify(refused.body)).toBe(409);
        expect(refused.body).toMatchObject({ statusCode: 409, code: 'import_running' });
        expect(refused.body.message).toMatch(/^Another import is being saved right now/);
        // a file that cannot be read gets the same answer: the guard comes first, so nothing of a second commit is even read
        expect((await commitAs(FINANCE, 'not a csv at all')).body.code).toBe('import_running');
        // the preview saves nothing, so it is not held up
        expect((await previewAs(FINANCE, file)).status).toBe(200);
      },
      { timeout: 120_000, maxWait: 10_000 },
    );
    expect(await entryCount()).toBe(before);
    expect((await importedAudit()).length).toBe(audits);
    const saved = await commit(file);
    expect(saved.created.map((c) => c.ref)).toEqual(['L1']);
  });

  it('a commit that is really running holds the others off: the first is saved (201), the second is refused (409), the lock is gone afterwards', async () => {
    const first = csv(...entryRows('G1', '2026-11-12', fresh(), 'Gate one'));
    const second = csv(...entryRows('G2', '2026-11-12', fresh(), 'Gate two'));
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const running = new Promise<void>((resolve) => (started = resolve));
    const real = journal.createDraftTx.bind(journal);
    const spy = vi.spyOn(journal, 'createDraftTx').mockImplementation(async (tx, input, ctx) => {
      started();
      await gate;
      return real(tx, input, ctx);
    });
    try {
      const firstDone = commitAs(FINANCE, first).then((r) => r);
      await running; // the first commit is inside its entry now
      const refused = await commitAs(FINANCE, second);
      expect(refused.status, JSON.stringify(refused.body)).toBe(409);
      expect(refused.body.code).toBe('import_running');
      expect(await prisma.journalEntry.count({ where: { purpose: 'sheet:G2' } })).toBe(0);
      release();
      const done = await firstDone;
      expect(done.status, JSON.stringify(done.body)).toBe(201);
      expect(sheetImportCommitViewSchema.parse(done.body).created.map((c) => c.ref)).toEqual(['G1']);
    } finally {
      release();
      spy.mockRestore();
    }
    expect(await advisoryLocksHeld()).toBe(0);
    const later = await commit(second); // the refused one can simply be sent again
    expect(later.created.map((c) => c.ref)).toEqual(['G2']);
  });

  it('the lock is released whatever the first commit ended with: a real fault (500), nothing to save (409), a file that cannot be read (400), a commit that saved', async () => {
    const one = csv(...entryRows('E1', '2026-11-12', fresh(), 'After a fault'));
    const spy = vi.spyOn(journal, 'createDraftTx').mockImplementation(async () => {
      throw new Error('the database went away');
    });
    try {
      expect((await commitAs(FINANCE, one)).status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(await advisoryLocksHeld()).toBe(0);

    // the same file again is now saved, so nothing was left locked
    const saved = await commitAs(FINANCE, one);
    expect([saved.status, saved.body.code]).toEqual([201, undefined]);

    // nothing to save (every entry is a duplicate): 409 nothing_to_save, then another commit still runs
    const dup = await commitAs(FINANCE, one);
    expect([dup.status, dup.body.code]).toEqual([409, 'nothing_to_save']);
    expect(await advisoryLocksHeld()).toBe(0);

    // a file that cannot be read: 400, then another commit still runs
    const broken = await commitAs(FINANCE, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x41, 0x41]));
    expect([broken.status, broken.body.code]).toEqual([400, 'excel_not_supported']);
    expect(await advisoryLocksHeld()).toBe(0);
    const next = await commitAs(FINANCE, csv(...entryRows('E2', '2026-11-12', fresh(), 'After a refusal')));
    expect([next.status, next.body.code]).toEqual([201, undefined]);
    expect(await advisoryLocksHeld()).toBe(0);
  });

  it('the people who may not import are refused (404) before the lock is even looked at: the lock is not taken by them', async () => {
    const before = await entryCount();
    for (const who of [OWNER, DIRECTOR, CTO, SALES, DEV]) {
      const r = await commitAs(who, csv(...entryRows('N1', '2026-11-12', fresh(), 'Not allowed')));
      expect([who, r.status, r.body.code]).toEqual([who, 404, 'not_found']);
    }
    expect(await entryCount()).toBe(before);
    expect(await advisoryLocksHeld()).toBe(0);
  });
});

// ===================================================================================================================== review fixes F6 and F7

describe('review fix F6: invisible marks in the text cells are removed before anything is saved', () => {
  it('"A", zero-width space, "1" and "A1" are one reference; the description is stored without the hidden marks; the Urdu joiners stay', async () => {
    const zw = ch(0x200b);
    const rlm = ch(0x200f);
    const joiner = ch(0x200d);
    const amount = fresh();
    const file = csv(
      `A${zw}1,2026-11-12,5200,Rent${zw} and${rlm} rates ${ch(0x061c)}${ch(0xfeff)}${ch(0x2060)}for ${joiner}Urdu,${amount},,`,
      `A1,2026-11-12,1100,Bank,,${amount},`,
    );
    const p = await preview(file);
    expect(p.entryCount).toBe(1); // "A", a zero-width space and "1" is the same reference as "A1"
    expect(p.goodEntryCount).toBe(1);
    const c = await commit(file);
    const stored = await byNumber(c.created[0].number);
    expect(stored.description).toBe(`Rent and rates for ${joiner}Urdu`);
    expect(stored.lines.map((l) => l.description)).toEqual([`Rent and rates for ${joiner}Urdu`, 'Bank']);
    for (const code of [0x200b, 0x200f, 0x061c, 0xfeff, 0x2060]) expect(stored.description.includes(ch(code)), `U+${code.toString(16)}`).toBe(false);
  });
});

describe('review fix F7: the audit row keeps the file name and the skipped references in a cleaned form', () => {
  it('control, direction and zero-width characters are gone, long references are cut to 80 characters, and a reference that starts with = stays text', async () => {
    const dirtyName = `nov${ch(0x202e)}${ch(0x200b)}ember.csv`;
    const badRef = `Bad${ch(0x200b)}${ch(0x202e)}ref${ch(0x07)}1`;
    const longRef = 'L'.repeat(200);
    const file = csv(
      ...entryRows('GOOD', '2026-11-12', fresh(), 'Good one'),
      ...entryRows(badRef, '2026-11-12', fresh(), 'Unknown account', '', '9999', '1100'),
      ...entryRows('=1+1', '2026-11-12', fresh(), 'Formula looking reference', '', '9999', '1100'),
      ...entryRows(longRef, '2026-11-12', fresh(), 'Too long reference'),
    );
    const c = await commit(file, { name: dirtyName });
    expect(c.created.map((x) => x.ref)).toEqual(['GOOD']);
    const audit = (await importedAudit()).pop()!;
    const details = audit.details as { fileName: string; skipped: string[]; skippedCount: number };
    expect(details.fileName).toBe('november.csv');
    expect(details.skippedCount).toBe(3);
    const skipped = details.skipped;
    expect(skipped).toHaveLength(3);
    for (const text of [details.fileName, ...skipped]) {
      expect(Array.from(text).length).toBeLessThanOrEqual(80);
      for (const c2 of text) {
        const code = c2.codePointAt(0)!;
        expect(code > 0x1f && !(code >= 0x7f && code <= 0x9f) && code !== 0x200b && code !== 0x202e, `U+${code.toString(16)} in "${text}"`).toBe(true);
      }
    }
    expect(skipped).toContain('Badref 1'); // the hidden marks vanished and the bell character became a space
    expect(skipped).toContain('=1+1'); // text as typed (an export neutralises the leading = itself)
    expect(skipped.some((s) => /^L+$/.test(s) && s.length <= 60)).toBe(true); // the long reference, cut
  });
});

// A last, small proof that the books themselves were not disturbed by all of the above: every posted entry balances, the trial balance holds.
describe('the books after all of it', () => {
  it('every entry the import made balances to the paisa, and an ordinary entry still posts', async () => {
    const lines = await prisma.journalEntry.findMany({ where: { purpose: { startsWith: 'sheet:' } }, select: { number: true, lines: { select: { baseDebit: true, baseCredit: true } } } });
    expect(lines.length).toBeGreaterThan(2500);
    for (const e of lines) {
      const d = e.lines.reduce((s, l) => s + BigInt(l.baseDebit.toFixed(2).replace('.', '')), 0n);
      const c = e.lines.reduce((s, l) => s + BigInt(l.baseCredit.toFixed(2).replace('.', '')), 0n);
      if (d !== c) throw new Error(`${e.number} does not balance`);
    }
    await postEntry(t, { date: '2026-11-21', memo: 'Ordinary entry after the imports', lines: pair(fresh()) });
  });
});
