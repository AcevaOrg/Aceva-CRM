import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SheetRowsPage } from '@aceva/contracts';
import { ActivityRecorder } from '../src/activity/activity-recorder.service';
import { SHEET_MAX_ROWS } from '../src/analysis/rules/sheet-rows-rules';
import { SheetRowsService } from '../src/analysis/sheet-rows.service';
import { watermarkLine } from '../src/common/export/watermark';
import { OutboxDispatcher } from '../src/events/outbox-dispatcher.service';
import { parseCsv } from '../src/finance/statement-csv';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER, makeClient, makeInvoice, pair, postEntry } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 11, task B3a: the CSV export of the spreadsheet, `GET /ledger/rows/export`, through the real endpoints (design 4.8, 5.1 route 2;
 * RECONCILIATION A.4, A.5, B8, B9). The books are eight posted entries of September 2026 (16 lines) and two that are not posted:
 *
 *   X1 =HYPERLINK(...)   1,000.00   X2 +1+1    500.00   X3 -2+3    250.00   X4 @SUM(...)   125.50     (text that spreadsheets run)
 *   X5 He said "hello", twice 50%   300.00     (quotes, a comma, a percent sign)
 *   F  USD 1,000.00 at 278 = 278,000.00 PKR    G  salary line tagged ACV-0006, 5,000.00    INV  invoice 3,000.00, client Acme "Traders", Ltd
 *   not posted: a draft (77.00) and an entry waiting for approval (88.00)
 *
 * The story: confirm again comes first and nothing is read without it; the file (headers, byte-order mark, the watermark as the first line,
 * the header, the rows, numbers that stay numbers, text that cannot run); the audit row and the activity row (the large-export alert); PKR
 * by default and USD only on request; the cap; who is refused. The Finance person holds no export key (levels 1 to 3 only).
 */
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006';
const SALES = 'ACV-0009';
const FROM = '2026-09-01';
const TO = '2026-09-30';
const RANGE = `from=${FROM}&to=${TO}`;
const BOM = '﻿';
const NL = '\r\n';
const HEADER = ['date', 'entry', 'status', 'source', 'account_code', 'account', 'description', 'client_or_vendor', 'project', 'employee', 'currency', 'rate', 'debit', 'credit', 'base_debit', 'base_credit'];
const AMOUNT = /^\d+\.\d{2}$/;
const INJECTION = '=HYPERLINK("http://evil.example/steal","click")';
const QUOTED = 'He said "hello", twice 50%';
const CLIENT = 'Acme "Traders", Ltd';

let t: TestApp;
let prisma: PrismaClient;
let recorder: ActivityRecorder;
let dispatcher: OutboxDispatcher;
let service: SheetRowsService;
const numbers: Record<string, string> = {};

/** Writes the activity buffer and delivers the outbox events it caused (the alert rules). */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await recorder.flush();
    await dispatcher.tick();
  }
}

const url = (query = RANGE) => `${API}/ledger/rows/export?${query}`;
const forgetStepUp = (empId: string) => prisma.session.updateMany({ where: { employee: { empId } }, data: { stepUpAt: null } });
const auditOf = (action: string, extra: Record<string, unknown> = {}) =>
  prisma.auditLog.findMany({ where: { action, ...extra }, orderBy: { occurredAt: 'asc' }, select: { targetType: true, targetId: true, outcome: true, reason: true, details: true, actor: { select: { empId: true } } } });
const exported = () => auditOf('sheet.exported');
const deniedAt = (who: string) => prisma.auditLog.findMany({ where: { action: 'access.denied', targetId: { contains: '/ledger/rows/export' }, actor: { empId: who } }, select: { reason: true, details: true } });
/** The rows of a file: one array per data row, keyed by the header names. */
const dataRows = (csv: string, headerAt = 1): Array<Record<string, string>> => {
  const all = parseCsv(csv);
  const head = all[headerAt];
  return all.slice(headerAt + 1).map((cells) => Object.fromEntries(head.map((h, i) => [h, cells[i] ?? ''])));
};
const sumOf = (rows: Array<Record<string, string>>, column: string): bigint => rows.reduce((s, r) => s + BigInt(r[column].replace('.', '')), 0n);
const text = (c: bigint): string => `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;
const downloadAs = async (who: string, query = RANGE) => {
  await t.stepUp(who);
  const r = await t.as(who).get(url(query));
  expect(r.status, `${who} ${query}: ${r.text.slice(0, 300)}`).toBe(200);
  return r;
};

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  // The large-export alert fires from 5 rows in this file (the default is 500).
  await prisma.systemSetting.upsert({ where: { section: 'alert-rules' }, update: { values: { outsideHours: false, largeExportRows: 5 } }, create: { section: 'alert-rules', values: { outsideHours: false, largeExportRows: 5 } } });
  await t.signInAll();
  recorder = t.app.get(ActivityRecorder);
  dispatcher = t.app.get(OutboxDispatcher);
  service = t.app.get(SheetRowsService);

  const project = ((await t.as(FINANCE).post(`${API}/finance-projects`).send({ code: 'ALPHA', name: 'Project Alpha' }).expect(201)).body as { id: string }).id;
  const client = await makeClient(t, CLIENT);
  numbers.X1 = await postEntry(t, { date: '2026-09-05', memo: INJECTION, lines: pair('1000.00', '5200'), projectId: project });
  numbers.X2 = await postEntry(t, { date: '2026-09-06', memo: '+1+1', lines: pair('500.00', '5200') });
  numbers.X3 = await postEntry(t, { date: '2026-09-07', memo: '-2+3', lines: pair('250.00', '5200') });
  numbers.X4 = await postEntry(t, { date: '2026-09-08', memo: '@SUM(A1:A9)', lines: pair('125.50', '5200') });
  numbers.X5 = await postEntry(t, { date: '2026-09-09', memo: QUOTED, lines: pair('300.00', '5200') });
  numbers.F = await postEntry(t, {
    date: '2026-09-10',
    memo: 'USD consulting',
    currency: 'USD',
    exchangeRate: '278',
    lines: [
      { account: '1110', debit: '1000.00' },
      { account: '4100', credit: '1000.00' },
    ],
  });
  numbers.G = await postEntry(t, {
    date: '2026-09-11',
    memo: 'Bonus for the month',
    lines: [
      { account: '5100', debit: '5000.00', empId: DEV1 },
      { account: '1100', credit: '5000.00' },
    ],
  });
  numbers.INV = (await makeInvoice(t, { issueDate: '2026-09-12', amount: '3000.00', partyId: client })).entryNumber;
  const account = async (code: string) => ((await t.as(FINANCE).get(`${API}/accounts`)).body as Array<{ code: string; id: string }>).find((a) => a.code === code)!.id;
  const lines = async (amount: string) => [
    { accountId: await account('5200'), debit: amount },
    { accountId: await account('1100'), credit: amount },
  ];
  numbers.DRAFT = ((await t.as(FINANCE).post(`${API}/journal-entries`).send({ date: '2026-09-20', description: 'Draft export row', lines: await lines('77.00'), submit: false }).expect(201)).body as { number: string }).number;
  numbers.WAITING = ((await t.as(FINANCE).post(`${API}/journal-entries`).send({ date: '2026-09-21', description: 'Waiting export row', lines: await lines('88.00'), submit: true }).expect(201)).body as { number: string }).number;
}, 600000);

afterAll(async () => {
  service.maxRows = SHEET_MAX_ROWS;
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ------------------------------------------------------------------------------------------------------------------ confirm again first

describe('confirm again comes first, and nothing is read without it', () => {
  it('the Director without a recent confirmation gets 403 step_up_required; the books are never read; nothing of the data leaves', async () => {
    await forgetStepUp(DIRECTOR);
    const read = vi.spyOn(service as unknown as { permissionsOf: () => Promise<string[]> }, 'permissionsOf');
    try {
      const r = await t.as(DIRECTOR).get(url());
      expect([r.status, r.body.code]).toEqual([403, 'step_up_required']);
      expect(r.headers['content-type']).toMatch(/application\/json/);
      expect(JSON.stringify(r.body)).not.toMatch(/HYPERLINK|Acme|1000\.00|278000/);
      expect(read).not.toHaveBeenCalled();
    } finally {
      read.mockRestore();
    }
  });

  it('the refusal is audited as a denied attempt naming the action; no export row and no activity row were written', async () => {
    const denied = await auditOf('access.denied', { reason: 'step_up_required', targetType: 'sheet' });
    expect(denied).toHaveLength(1);
    expect(denied[0]).toMatchObject({ outcome: 'denied', targetId: `${FROM}..${TO}`, details: { attempted: 'sheet.export' }, actor: { empId: DIRECTOR } });
    expect(await exported()).toHaveLength(0);
    expect(await prisma.activityEvent.count({ where: { action: 'export', module: 'Spreadsheet' } })).toBe(0);
  });

  it('the order of the checks: a range that cannot work is 400 bad_range BEFORE anybody is asked to confirm again', async () => {
    await forgetStepUp(DIRECTOR);
    const before = (await auditOf('access.denied', { reason: 'step_up_required', targetType: 'sheet' })).length;
    const r = await t.as(DIRECTOR).get(url(`from=${TO}&to=${FROM}`));
    expect([r.status, r.body.code]).toEqual([400, 'bad_range']);
    expect((await auditOf('access.denied', { reason: 'step_up_required', targetType: 'sheet' })).length).toBe(before);
  });

  it('a bad request is the usual validation error, and still nothing is exported', async () => {
    await t.stepUp(DIRECTOR);
    for (const query of [`${RANGE}&display=EUR`, `${RANGE}&display=usd`, `${RANGE}&status=maybe`, `${RANGE}&account=x`, `${RANGE}&currency=EUR`, `${RANGE}&q=${encodeURIComponent('<b>')}`, 'from=2026-02-30']) {
      expect([query, (await t.as(DIRECTOR).get(url(query))).status]).toEqual([query, 400]);
    }
    expect(await exported()).toHaveLength(0);
  });

  it('the cap is checked after the confirmation: with no confirmation it is step_up_required, with one it is too_many_rows', async () => {
    try {
      service.maxRows = 10;
      await forgetStepUp(DIRECTOR);
      expect((await t.as(DIRECTOR).get(url())).body.code).toBe('step_up_required');
      await t.stepUp(DIRECTOR);
      const r = await t.as(DIRECTOR).get(url());
      expect(r.status).toBe(400);
      expect(r.body).toMatchObject({ code: 'too_many_rows', total: 16 });
      expect(r.text).not.toMatch(/HYPERLINK/);
      expect(await exported()).toHaveLength(0);
      expect(await prisma.activityEvent.count({ where: { action: 'export', module: 'Spreadsheet' } })).toBe(0);
      service.maxRows = 16; // exactly the cap is still served
      expect((await t.as(DIRECTOR).get(url())).status).toBe(200);
    } finally {
      service.maxRows = SHEET_MAX_ROWS;
    }
    expect((await exported()).length).toBe(1); // that one served export
  });
});

// ------------------------------------------------------------------------------------------------------------------ the file

describe('the Director after confirming again: the file', () => {
  let r: Awaited<ReturnType<typeof downloadAs>>;
  let csv = '';
  let rows: Array<Record<string, string>> = [];
  let moment: [Date, Date] = [new Date(), new Date()];
  const before = { exports: 0 };

  it('is a CSV download: the headers, never cached, never sniffed, a file name with only letters, digits and hyphens and the class word', async () => {
    before.exports = (await exported()).length;
    const start = t.clock.now();
    r = await downloadAs(DIRECTOR);
    moment = [start, t.clock.now()];
    expect(r.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(r.headers['content-disposition']).toBe(`attachment; filename="ledger-sheet-${FROM}-${TO}-CONFIDENTIAL.csv"`);
    expect(r.headers['cache-control']).toBe('private, no-store');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    const name = /^attachment; filename="([^"]*)"$/.exec(r.headers['content-disposition'])![1];
    expect(name).toMatch(/^[A-Za-z0-9-]+\.csv$/);
    csv = r.text;
  });

  it('starts with the byte-order mark and the exact watermark as the first line: "Confidential, exported by ACV-0003 on <day> <time> (Pakistan time)"', () => {
    expect(csv.startsWith(BOM)).toBe(true);
    expect(csv.charCodeAt(1)).not.toBe(0xfeff); // one mark, not two
    const first = csv.slice(1).split(NL)[0];
    expect(first).toMatch(/^"Confidential, exported by ACV-0003 on \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2} \(Pakistan time\)"$/);
    expect(moment.map((d) => `"${watermarkLine(DIRECTOR, d, 'confidential')}"`)).toContain(first); // the minute may change between the two clock reads
    expect(first).not.toMatch(/HIGHLY/); // the sheet is CONFIDENTIAL; statements and the audit log are HIGHLY CONFIDENTIAL
  });

  it('the second line is the header, the rest are the 16 lines of the window with CRLF endings; PKR by default: no USD column, no rate note', () => {
    const lines = csv.slice(1).split(NL);
    expect(lines[1]).toBe(HEADER.join(','));
    expect(lines.at(-1)).toBe(''); // CRLF after the last row
    rows = dataRows(csv);
    expect(rows).toHaveLength(16);
    expect(csv).not.toMatch(/display_|USD at|converted|per USD/);
    expect(parseCsv(csv)[1]).toEqual(HEADER);
  });

  it('numbers stay numbers: every amount cell is plain digits with two decimals, no separators, no apostrophe', () => {
    for (const row of rows) for (const column of ['debit', 'credit', 'base_debit', 'base_credit']) expect(row[column], `${row.entry} ${column}`).toMatch(AMOUNT);
    expect(csv).not.toMatch(/'\d+\.\d{2}/);
    const line = csv.slice(1).split(NL).find((l) => l.includes('Bonus for the month') && l.includes('5100'))!;
    expect(line.endsWith(',5000.00,0.00,5000.00,0.00')).toBe(true);
  });

  it('one row per ledger line with every fact: entry, status, source, account, text, client, project, employee, currency, rate, both amounts', () => {
    const x1 = rows.filter((x) => x.entry === numbers.X1);
    expect(x1).toHaveLength(2);
    expect(x1.find((x) => x.account_code === '5200')).toMatchObject({
      date: '2026-09-05',
      status: 'posted',
      source: 'manual',
      project: 'ALPHA',
      employee: '',
      currency: 'PKR',
      rate: '1.000000',
      debit: '1000.00',
      credit: '0.00',
      base_debit: '1000.00',
      base_credit: '0.00',
    });
    expect(rows.find((x) => x.entry === numbers.G && x.account_code === '5100')).toMatchObject({ employee: DEV1, debit: '5000.00' });
    const usd = rows.filter((x) => x.entry === numbers.F);
    expect(usd.find((x) => x.account_code === '1110')).toMatchObject({ currency: 'USD', rate: '278.000000', debit: '1000.00', base_debit: '278000.00', credit: '0.00' });
    expect(usd.find((x) => x.account_code === '4100')).toMatchObject({ currency: 'USD', credit: '1000.00', base_credit: '278000.00' });
    expect(rows.filter((x) => x.entry === numbers.INV).some((x) => x.source === 'invoice' && x.client_or_vendor === CLIENT)).toBe(true); // quotes and a comma in a name survive
  });

  it('only what the screen would show for the same filters: posted lines (in the books), not the draft or the waiting entry', () => {
    const entries = new Set(rows.map((x) => x.entry));
    expect(entries).toEqual(new Set(['X1', 'X2', 'X3', 'X4', 'X5', 'F', 'G', 'INV'].map((k) => numbers[k])));
    expect(entries.has(numbers.DRAFT)).toBe(false);
    expect(entries.has(numbers.WAITING)).toBe(false);
  });

  it('the totals of the file are the exact sums: gross debit equals gross credit, both 288,175.50 PKR', () => {
    const expected = 1000_00n + 500_00n + 250_00n + 125_50n + 300_00n + 278000_00n + 5000_00n + 3000_00n; // PKR paisa
    expect(sumOf(rows, 'base_debit')).toBe(expected);
    expect(sumOf(rows, 'base_credit')).toBe(expected);
    expect(text(expected)).toBe('288175.50');
  });

  it('text that a spreadsheet would run is made harmless: = + - @ get an apostrophe in front; nothing else is touched', () => {
    const description = (key: string) => rows.find((x) => x.entry === numbers[key] && x.account_code === '5200')!.description;
    expect(description('X1')).toBe(`'${INJECTION}`);
    expect(description('X2')).toBe("'+1+1");
    expect(description('X3')).toBe("'-2+3");
    expect(description('X4')).toBe("'@SUM(A1:A9)");
    expect(description('X5')).toBe(QUOTED); // quotes, a comma and a percent sign need no apostrophe
    // not one text cell of the file starts with a formula character (the amount columns are numbers, the watermark is the first line)
    const textColumns = HEADER.filter((h) => !['debit', 'credit', 'base_debit', 'base_credit'].includes(h));
    for (const row of rows) for (const column of textColumns) expect(row[column], `${row.entry} ${column}`).not.toMatch(/^[=+\-@\t\r]/);
    // and the raw file has no line whose description cell begins with a bare formula
    expect(csv).not.toMatch(/,=HYPERLINK|,"=HYPERLINK|,\+1\+1,|,-2\+3,|,@SUM/);
  });

  it('the lines are in the order of the screen (newest first) and are exactly the lines of the same window on screen', async () => {
    expect(rows.map((x) => x.date)).toEqual([...rows.map((x) => x.date)].sort().reverse());
    const screen = (await t.as(DIRECTOR).get(`${API}/ledger/rows?${RANGE}`)).body as SheetRowsPage;
    const key = (e: string, code: string, debit: string, credit: string) => `${e}|${code}|${debit}|${credit}`;
    expect(rows.map((x) => key(x.entry, x.account_code, x.base_debit, x.base_credit))).toEqual(screen.items.map((i) => key(i.entryNumber, i.accountCode, i.baseDebit, i.baseCredit)));
    expect(screen.totals.debit).toBe(text(sumOf(rows, 'base_debit')));
  });

  it('writes one audit row: format, rows, currency, status, the dates; never the data', async () => {
    const written = await exported();
    expect(written).toHaveLength(before.exports + 1);
    const row = written.at(-1)!;
    expect(row).toMatchObject({ targetType: 'sheet', targetId: `${FROM}..${TO}`, outcome: 'success', actor: { empId: DIRECTOR } });
    expect(row.details).toEqual({ format: 'csv', rows: 16, currency: 'PKR', status: 'in_books', filtered: false, from: FROM, to: TO });
    const dump = JSON.stringify(written);
    for (const secret of ['HYPERLINK', 'Acme', 'Bonus', '1000.00', '278000', 'SUM(', 'X1', 'JE-2026']) expect(dump, secret).not.toContain(secret);
  });

  it('is one activity record with the row count; the large-export alert fires at the threshold (5 rows here)', async () => {
    await settle();
    const events = await prisma.activityEvent.findMany({ where: { employee: { empId: DIRECTOR }, action: 'export', module: 'Spreadsheet' }, orderBy: { occurredAt: 'asc' } });
    expect(events.length).toBeGreaterThan(0);
    const last = events.at(-1)!;
    expect(last).toMatchObject({ financeLinked: true, target: `sheet ${FROM}..${TO}`, description: 'Exported 16 rows of sheet (CSV)' });
    expect(last.details).toMatchObject({ rows: 16, format: 'csv', route: 'GET /ledger/rows/export' });
    const alerts = await prisma.securityAlert.findMany({ where: { employee: { empId: DIRECTOR }, kind: 'large_export' } });
    expect(alerts.length).toBeGreaterThan(0);
    expect(alerts.at(-1)).toMatchObject({ rule: 'Large export of finance data', details: '16 rows exported from Spreadsheet.' });
  });
});

// ------------------------------------------------------------------------------------------------------------------ filters, names, the empty file

describe('the same filters as the screen; the file name; an empty window', () => {
  it('a filter is applied and says so in the audit row ("filtered", never which filter): status draft, a project, a search', async () => {
    const draft = await downloadAs(DIRECTOR, `${RANGE}&status=draft`);
    const draftRows = dataRows(draft.text);
    expect(draftRows).toHaveLength(2);
    expect(draftRows.every((x) => x.entry === numbers.DRAFT && x.status === 'draft')).toBe(true);
    expect((await exported()).at(-1)!.details).toMatchObject({ rows: 2, status: 'draft', filtered: false });

    const project = (await t.as(FINANCE).get(`${API}/finance-projects`)).body as Array<{ code: string; id: string }>;
    const alpha = await downloadAs(DIRECTOR, `${RANGE}&project=${project.find((p) => p.code === 'ALPHA')!.id}`);
    expect(dataRows(alpha.text).map((x) => x.entry)).toEqual([numbers.X1, numbers.X1]);
    expect((await exported()).at(-1)!.details).toMatchObject({ rows: 2, filtered: true });
    expect(JSON.stringify((await exported()).at(-1)!.details)).not.toContain(project[0].id);

    const pct = await downloadAs(DIRECTOR, `${RANGE}&q=${encodeURIComponent('%')}`); // % is a letter here: only the licence text with a percent sign
    expect(new Set(dataRows(pct.text).map((x) => x.entry))).toEqual(new Set([numbers.X5]));
  });

  it('the file name follows the range: both days, or "start" and "end" for an open end', async () => {
    expect((await downloadAs(DIRECTOR, `from=2026-09-05`)).headers['content-disposition']).toBe('attachment; filename="ledger-sheet-2026-09-05-end-CONFIDENTIAL.csv"');
    expect((await downloadAs(DIRECTOR, `to=2026-09-05`)).headers['content-disposition']).toBe('attachment; filename="ledger-sheet-start-2026-09-05-CONFIDENTIAL.csv"');
    expect((await downloadAs(DIRECTOR, '')).headers['content-disposition']).toBe('attachment; filename="ledger-sheet-start-end-CONFIDENTIAL.csv"');
  });

  it('an empty window is a valid file: the watermark and the header, nothing else; the audit row says 0 rows and no alert is raised', async () => {
    const r = await downloadAs(DIRECTOR, 'from=2020-01-01&to=2020-01-31');
    const lines = r.text.slice(1).split(NL);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^"Confidential, exported by ACV-0003 on /);
    expect(lines[1]).toBe(HEADER.join(','));
    expect(lines[2]).toBe('');
    expect((await exported()).at(-1)!.details).toMatchObject({ rows: 0, from: '2020-01-01', to: '2020-01-31' });
  });
});

// ------------------------------------------------------------------------------------------------------------------ PKR and USD

describe('PKR by default; USD only when asked, and then the file says the rate and its day', () => {
  it('with no rate saved, USD is 400 rate_missing and nothing is exported or logged', async () => {
    await t.stepUp(DIRECTOR);
    const before = (await exported()).length;
    const r = await t.as(DIRECTOR).get(url(`${RANGE}&display=USD`));
    expect([r.status, r.body.code]).toEqual([400, 'rate_missing']);
    expect(r.text).not.toMatch(/HYPERLINK/);
    expect((await exported()).length).toBe(before);
  });

  it('with a rate: the PKR columns stay, two converted columns and a note line are added, the file name does not change, the audit row says USD', async () => {
    await t.as(FINANCE).post(`${API}/exchange-rates`).send({ date: TO, rate: '281' }).expect(201);
    const r = await downloadAs(DIRECTOR, `${RANGE}&display=USD`);
    const all = parseCsv(r.text);
    expect(all[0][0]).toMatch(/^Confidential, exported by ACV-0003 on /);
    expect(all[1]).toEqual([`Amounts are PKR. The last two columns are converted to USD at 281.000000 PKR per USD (rate of ${TO}), line by line, so their sum can differ from the converted total by a few cents.`]);
    expect(all[2]).toEqual([...HEADER, 'display_debit_usd', 'display_credit_usd']);
    const rows = dataRows(r.text, 2);
    expect(rows).toHaveLength(16);
    const x1 = rows.find((x) => x.entry === numbers.X1 && x.account_code === '5200')!;
    expect(x1).toMatchObject({ base_debit: '1000.00', display_debit_usd: '3.56', display_credit_usd: '0.00' }); // 1,000.00 / 281 = 3.558...
    const usd = rows.find((x) => x.entry === numbers.F && x.account_code === '1110')!;
    expect(usd).toMatchObject({ base_debit: '278000.00', display_debit_usd: '989.32' }); // 278,000.00 / 281
    expect(r.headers['content-disposition']).toBe(`attachment; filename="ledger-sheet-${FROM}-${TO}-CONFIDENTIAL.csv"`);
    expect((await exported()).at(-1)!.details).toMatchObject({ rows: 16, currency: 'USD' });
    expect(JSON.stringify((await exported()).at(-1)!.details)).not.toContain('281');
  });

  it('the PKR export of the same window is unchanged by the saved rate; "display=PKR" and no display are the same file', async () => {
    const plain = await downloadAs(DIRECTOR);
    const asked = await downloadAs(DIRECTOR, `${RANGE}&display=PKR`);
    expect(plain.text.split(NL).slice(1)).toEqual(asked.text.split(NL).slice(1));
    expect(parseCsv(plain.text)[1]).toEqual(HEADER);
    expect(plain.text).not.toMatch(/display_|per USD/);
    expect((await exported()).at(-1)!.details).toMatchObject({ currency: 'PKR' });
  });

  it('the rate is the one saved on or before the end of the window (a later rate is not used); with no end date, today\'s', async () => {
    await t.as(FINANCE).post(`${API}/exchange-rates`).send({ date: '2026-10-15', rate: '300' }).expect(201);
    const september = parseCsv((await downloadAs(DIRECTOR, `${RANGE}&display=USD`)).text);
    expect(september[1][0]).toContain('281.000000');
    const october = parseCsv((await downloadAs(DIRECTOR, 'from=2026-09-01&to=2026-10-31&display=USD')).text);
    expect(october[1][0]).toContain('300.000000 PKR per USD (rate of 2026-10-15)');
    const open = parseCsv((await downloadAs(DIRECTOR, 'from=2026-09-01&display=USD')).text);
    expect(open[1][0]).toContain('300.000000 PKR per USD (rate of 2026-10-15)');
  });
});

// ------------------------------------------------------------------------------------------------------------------ who

describe('who may export', () => {
  it('the Owner may, after confirming again: the first line carries ACV-0001; the audit row and the alert are the Owner\'s', async () => {
    await forgetStepUp(OWNER);
    expect((await t.as(OWNER).get(url())).body.code).toBe('step_up_required');
    const r = await downloadAs(OWNER);
    expect(r.text.slice(1).split(NL)[0]).toMatch(/^"Confidential, exported by ACV-0001 on /);
    expect(dataRows(r.text)).toHaveLength(16);
    const written = await auditOf('sheet.exported', { actor: { empId: OWNER } });
    expect(written).toHaveLength(1);
    expect(written[0].details).toMatchObject({ rows: 16, currency: 'PKR' });
    await settle();
    expect(await prisma.securityAlert.count({ where: { employee: { empId: OWNER }, kind: 'large_export' } })).toBe(1);
  });

  it('Finance holds no export key: 404 on the route, even after confirming again; audited with what is missing; nothing exported', async () => {
    await t.stepUp(FINANCE);
    const before = (await exported()).length;
    const r = await t.as(FINANCE).get(url());
    expect([r.status, r.body.code]).toEqual([404, 'not_found']);
    expect(r.text).not.toMatch(/HYPERLINK|Confidential/);
    const denied = await deniedAt(FINANCE);
    expect(denied).toHaveLength(1);
    expect(denied[0]).toMatchObject({ reason: 'missing_permission', details: { missing: 'finance.export' } });
    expect((await exported()).length).toBe(before);
    // the screen itself is still theirs
    expect((await t.as(FINANCE).get(`${API}/ledger/rows?${RANGE}`)).status).toBe(200);
  });

  it('the CTO, Sales and a developer: 404, audited; nobody signed in: 401', async () => {
    const before = (await exported()).length;
    for (const who of [CTO, SALES, DEV1]) {
      const r = await t.as(who).get(url());
      expect([who, r.status, r.body.code]).toEqual([who, 404, 'not_found']);
      const denied = await deniedAt(who);
      expect(denied.length, who).toBeGreaterThan(0);
      expect(String((denied[0].details as { missing: string }).missing), who).toContain('finance.export');
    }
    expect((await t.as(null).get(url())).status).toBe(401);
    expect((await exported()).length).toBe(before);
  });

  it('a person at level 4 who somehow holds the key is refused 403 export_level_not_allowed, before any confirm-again; audited with the level', async () => {
    const duty = await prisma.duty.findUniqueOrThrow({ where: { key: 'finance' } });
    const permission = await prisma.permission.findUniqueOrThrow({ where: { key: 'finance.export' } });
    await prisma.dutyPermission.create({ data: { dutyId: duty.id, permissionId: permission.id } });
    try {
      await forgetStepUp(FINANCE);
      const before = (await exported()).length;
      const r = await t.as(FINANCE).get(url());
      expect([r.status, r.body.code]).toEqual([403, 'export_level_not_allowed']); // not step_up_required: the level comes first
      expect(r.text).not.toMatch(/HYPERLINK|Confidential, exported/);
      const denied = await auditOf('access.denied', { reason: 'export_level_not_allowed', actor: { empId: FINANCE } });
      expect(denied).toHaveLength(1);
      expect(denied[0]).toMatchObject({ outcome: 'denied', targetType: 'sheet', details: { attempted: 'sheet.export', level: 4 } });
      expect(await auditOf('access.denied', { reason: 'step_up_required', actor: { empId: FINANCE } })).toHaveLength(0);
      await t.stepUp(FINANCE);
      expect((await t.as(FINANCE).get(url())).body.code).toBe('export_level_not_allowed'); // confirming does not help
      expect((await exported()).length).toBe(before);
    } finally {
      await prisma.dutyPermission.delete({ where: { dutyId_permissionId: { dutyId: duty.id, permissionId: permission.id } } });
    }
    expect((await t.as(FINANCE).get(url())).status).toBe(404); // the key is gone again
  });
});
