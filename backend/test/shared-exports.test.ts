import { outboxEventSchema } from '@aceva/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ActivityRecorder } from '../src/activity/activity-recorder.service';
import { OutboxDispatcher } from '../src/events/outbox-dispatcher.service';
import { dec } from '../src/common/money';
import { watermarkLine } from '../src/common/export/watermark';
import { ExportRecorder } from '../src/exports/export-recorder.service';
import { LedgerPostingPort } from '../src/finance/ledger-posting.port';
import type { PrismaClient } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, type TestApp } from './helpers/app';
import { API, approveEntry, closeMonth, CODES, DIRECTOR, FINANCE, makeInvoice, OWNER, pair, postEntry, postPayrollEntry } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Shared by Modules 10 to 12 (S2b): the one ExportRecorder behind the ledger export, the events the finished modules now emit
 * (entry submitted, close requested, month closed, correction requested), the "as at" aging fix, and the refusal of finance data on
 * POST /activity/export. Entries are dated July to October 2026 so nothing depends on the day the test runs.
 */
const DEV1 = 'ACV-0006';

let t: TestApp;
let prisma: PrismaClient;
let recorder: ActivityRecorder;
let dispatcher: OutboxDispatcher;

/** Writes the activity buffer and delivers the outbox events it caused (the alert rules, then the alert mails). */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await recorder.flush();
    await dispatcher.tick();
  }
}

/** The outbox rows of one type, oldest first, each checked against the real event contract. */
async function eventsOf(type: string) {
  const rows = await prisma.outboxEvent.findMany({ where: { type }, orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }] });
  return rows.map((e) => {
    const parsed = outboxEventSchema.parse({ id: e.id, type: e.type, version: e.version, occurredAt: e.occurredAt.toISOString(), actor: e.actor, payload: e.payload });
    return { actor: parsed.actor, payload: parsed.payload as Record<string, unknown> };
  });
}

const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  await prisma.systemSetting.upsert({ where: { section: 'alert-rules' }, update: { values: { outsideHours: false, largeExportRows: 5 } }, create: { section: 'alert-rules', values: { outsideHours: false, largeExportRows: 5 } } });
  await t.signInAll();
  recorder = t.app.get(ActivityRecorder);
  dispatcher = t.app.get(OutboxDispatcher);
  await settle();
}, 180000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// -------------------------------------------------------------------------------------------------- the books of this file

const august: string[] = [];

describe('the shared finance fixtures build the same books for every module', () => {
  it('posts three August entries through the real API (Finance makes them, the Director approves them)', async () => {
    august.push(await postEntry(t, { date: '2026-08-05', memo: 'Stationery', lines: pair('1500.00', CODES.officeExpense, CODES.bankPkr) }));
    august.push(await postEntry(t, { date: '2026-08-12', memo: 'Hosting', lines: pair('2500.00', CODES.software, CODES.bankPkr) }));
    august.push(await postEntry(t, { date: '2026-08-20', memo: 'Client work', lines: [{ account: CODES.bankPkr, debit: '9000.00' }, { account: CODES.serviceIncome, credit: '9000.00' }] }));
    expect(august).toHaveLength(3);
    for (const n of august) expect(n).toMatch(/^JE-\d{4}-\d{4}$/);
    const [finance, director] = await Promise.all([FINANCE, DIRECTOR].map((empId) => prisma.employee.findUniqueOrThrow({ where: { empId }, select: { id: true } })));
    const posted = await prisma.journalEntry.findMany({ where: { number: { in: august } }, select: { status: true, makerId: true, approvedBy: true } });
    expect(posted).toHaveLength(3);
    for (const e of posted) expect(e).toEqual({ status: 'posted', makerId: finance.id, approvedBy: director.id });
  });
});

// -------------------------------------------------------------------------------------------------- the ledger export

describe('GET /ledger/export goes through the ExportRecorder', () => {
  const url = `${API}/ledger/export?from=2026-08-01&to=2026-08-31`;

  it('is a global service of the app', () => {
    expect(t.app.get(ExportRecorder, { strict: false })).toBeInstanceOf(ExportRecorder);
  });

  it('Finance (no finance.export) gets 404, not 403, and nothing is exported or recorded as an export', async () => {
    await t.as(FINANCE).get(url).expect(404);
    expect(await prisma.auditLog.count({ where: { action: 'finance.export' } })).toBe(0);
  });

  it('the Director must confirm again first: 403 step_up_required, audited as a denied attempt, nothing exported', async () => {
    const r = await t.as(DIRECTOR).get(url).expect(403);
    expect(r.body.code).toBe('step_up_required');
    expect(await prisma.auditLog.count({ where: { action: 'finance.export' } })).toBe(0);
    const denied = await prisma.auditLog.findMany({ where: { action: 'access.denied', reason: 'step_up_required', actor: { empId: DIRECTOR }, targetType: 'ledger' } });
    expect(denied).toHaveLength(1);
    expect(denied[0]).toMatchObject({ outcome: 'denied', targetId: '2026-08-01..2026-08-31', details: { attempted: 'finance.export' } });
  });

  it('after confirming: the file starts with the new watermark line, has the headers of a download, and no byte-order mark', async () => {
    await t.stepUp(DIRECTOR);
    const before = t.clock.now();
    const r = await t.as(DIRECTOR).get(url).expect(200);
    const after = t.clock.now();
    expect(r.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(r.headers['content-disposition']).toBe('attachment; filename="ledger-2026-08-01-2026-08-31.csv"');
    expect(r.headers['cache-control']).toBe('private, no-store');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    const lines = r.text.split('\r\n');
    expect(lines[0]).toMatch(/^"Confidential, exported by ACV-0003 on \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2} \(Pakistan time\)"$/);
    expect([watermarkLine(DIRECTOR, before), watermarkLine(DIRECTOR, after)].map((w) => `"${w}"`)).toContain(lines[0]); // the minute may change between the two clock reads
    expect(r.text.charCodeAt(0)).not.toBe(0xfeff);
    expect(lines[1]).toBe('date,entry,source,account_code,account,description,client_or_vendor,project,employee,currency,rate,debit,credit,base_debit,base_credit');
    expect(lines.filter((l) => l.length > 0)).toHaveLength(2 + 6); // the watermark, the header, and the six lines of the three entries
    for (const n of august) expect(r.text).toContain(n);
  });

  it('writes one audit row with the format and the row count, and never the data', async () => {
    const rows = await prisma.auditLog.findMany({ where: { action: 'finance.export' }, select: { targetType: true, targetId: true, outcome: true, details: true, actor: { select: { empId: true } } } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ targetType: 'ledger', targetId: '2026-08-01..2026-08-31', outcome: 'success', actor: { empId: DIRECTOR } });
    expect(rows[0].details).toEqual({ format: 'csv', rows: 6 });
    const text = JSON.stringify(rows);
    for (const secret of ['Stationery', 'Hosting', 'Client work', '1500.00', '9000.00', 'JE-20']) expect(text).not.toContain(secret);
  });

  it('writes the activity note with the row count, so the large-export alert works (threshold 5 rows in this file)', async () => {
    await settle();
    const events = await prisma.activityEvent.findMany({ where: { employee: { empId: DIRECTOR }, action: 'export' }, orderBy: { occurredAt: 'asc' } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ module: 'Ledger', financeLinked: true, target: 'ledger 2026-08-01..2026-08-31', description: 'Exported 6 rows of ledger (CSV)' });
    expect(events[0].details).toMatchObject({ rows: 6, format: 'csv', route: 'GET /ledger/export' });
    const alerts = await prisma.securityAlert.findMany({ where: { employee: { empId: DIRECTOR }, kind: 'large_export' } });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ rule: 'Large export of finance data', details: '6 rows exported from Ledger.' });
  });

  it('the Owner may export too (after confirming); the CTO, Finance and a developer get 404', async () => {
    expect((await t.as(OWNER).get(url).expect(403)).body.code).toBe('step_up_required');
    await t.stepUp(OWNER);
    const r = await t.as(OWNER).get(url).expect(200);
    expect(r.text.split('\r\n')[0]).toMatch(/^"Confidential, exported by ACV-0001 on /);
    expect(await prisma.auditLog.count({ where: { action: 'finance.export', actor: { empId: OWNER } } })).toBe(1);
    for (const who of ['ACV-0004', FINANCE, DEV1]) await t.as(who).get(url).expect(404);
    expect(await prisma.auditLog.count({ where: { action: 'finance.export' } })).toBe(2); // the Director's and the Owner's, nothing else
  });

  it('the levels 1 to 3 rule is the recorder\'s, so the ledger export has it: a level 4 person who somehow holds finance.export gets 403 export_level_not_allowed, audited, before any confirm-again', async () => {
    const duty = await prisma.duty.findUniqueOrThrow({ where: { key: 'finance' } });
    const permission = await prisma.permission.findUniqueOrThrow({ where: { key: 'finance.export' } });
    await prisma.dutyPermission.create({ data: { dutyId: duty.id, permissionId: permission.id } });
    const exportsBefore = await prisma.auditLog.count({ where: { action: 'finance.export' } });
    try {
      await prisma.session.updateMany({ where: { employee: { empId: FINANCE } }, data: { stepUpAt: null } });
      const r = await t.as(FINANCE).get(url);
      expect([r.status, r.body.code]).toEqual([403, 'export_level_not_allowed']); // not step_up_required: the level is checked first
      expect(r.text).not.toContain('Stationery');
      const denied = await prisma.auditLog.findMany({ where: { action: 'access.denied', reason: 'export_level_not_allowed', actor: { empId: FINANCE } }, select: { outcome: true, targetType: true, targetId: true, details: true } });
      expect(denied).toEqual([{ outcome: 'denied', targetType: 'ledger', targetId: '2026-08-01..2026-08-31', details: { attempted: 'finance.export', level: 4 } }]); // one row: the check runs once
      expect(await prisma.auditLog.count({ where: { action: 'access.denied', reason: 'step_up_required', actor: { empId: FINANCE } } })).toBe(0);
      // confirming again does not help: the level still refuses
      await t.stepUp(FINANCE);
      expect((await t.as(FINANCE).get(url)).body.code).toBe('export_level_not_allowed');
      expect(await prisma.auditLog.count({ where: { action: 'finance.export' } })).toBe(exportsBefore); // nothing was exported
    } finally {
      await prisma.dutyPermission.delete({ where: { dutyId_permissionId: { dutyId: duty.id, permissionId: permission.id } } });
    }
    await t.as(FINANCE).get(url).expect(404); // the key is gone again
    // (the Owner and the Director, levels 1 and 2, are not affected: the two tests above export as them after the level check)
  });

  it('the confirmation lasts five minutes in that session; then the next export asks again', async () => {
    await t.as(DIRECTOR).get(url).expect(200); // still inside the window: no new confirmation
    expect(await prisma.auditLog.count({ where: { action: 'finance.export', actor: { empId: DIRECTOR } } })).toBe(2);
    await t.as(FINANCE).get(`${API}/journal-entries`).expect(200); // keep the other finance sessions inside their 10-minute idle limit
    await t.as(OWNER).get(`${API}/journal-entries`).expect(200);
    t.clock.advance(5 * 60_000 + 5_000); // just past the 5 minutes
    expect((await t.as(DIRECTOR).get(url).expect(403)).body.code).toBe('step_up_required');
    expect(await prisma.auditLog.count({ where: { action: 'finance.export', actor: { empId: DIRECTOR } } })).toBe(2);
    await t.stepUp(DIRECTOR);
    await t.as(DIRECTOR).get(url).expect(200);
    expect(await prisma.auditLog.count({ where: { action: 'finance.export', actor: { empId: DIRECTOR } } })).toBe(3);
  });
});

// -------------------------------------------------------------------------------------------------- the events

describe('the finished modules emit the events Modules 10 to 12 read', () => {
  it('ledger.entry.submitted: one per submitted entry, in its transaction, with Emp-IDs and no amount', async () => {
    const submitted = await eventsOf('ledger.entry.submitted');
    for (const number of august) {
      const e = submitted.find((x) => x.payload.entryNumber === number);
      expect(e, number).toBeDefined();
      expect(e).toEqual({ actor: FINANCE, payload: { entryNumber: number, source: 'manual', makerEmpId: FINANCE, requiredLevel: 2, ownerNotice: null } });
    }
  });

  it('a capital entry says the Owner is told; an invoice (a system entry) is announced too, with its source', async () => {
    const capital = await postEntry(t, { date: '2026-10-06', memo: 'Capital injected', lines: [{ account: CODES.bankPkr, debit: '100000.00' }, { account: CODES.shareCapital, credit: '100000.00' }] });
    const invoice = await makeInvoice(t, { issueDate: '2026-10-07', dueDate: '2026-10-30', amount: '4000.00', partyName: 'Events client' });
    const submitted = await eventsOf('ledger.entry.submitted');
    expect(submitted.find((x) => x.payload.entryNumber === capital)).toEqual({ actor: FINANCE, payload: { entryNumber: capital, source: 'manual', makerEmpId: FINANCE, requiredLevel: 2, ownerNotice: 'capital_or_loan' } });
    expect(submitted.find((x) => x.payload.entryNumber === invoice.entryNumber)).toEqual({ actor: FINANCE, payload: { entryNumber: invoice.entryNumber, source: 'invoice', makerEmpId: FINANCE, requiredLevel: 2, ownerNotice: null } });
  });

  it('an entry the Director made goes one level up: requiredLevel 1, makerEmpId the Director', async () => {
    const director = await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR }, select: { id: true } });
    const entry = await t.app.get(PrismaService).$transaction((tx) =>
      t.app.get(LedgerPostingPort).createSystemEntry(tx, {
        source: 'advance',
        sourceRef: 'adv-events',
        purpose: 'payment',
        entryDate: '2026-09-25',
        description: 'Advance',
        makerId: director.id,
        lines: [
          { accountRole: 'employee_advances', debit: dec('10000') },
          { accountRole: 'accounts_receivable', credit: dec('10000') },
        ],
      }),
    );
    const found = (await eventsOf('ledger.entry.submitted')).find((x) => x.payload.entryNumber === entry.number);
    expect(found).toEqual({ actor: DIRECTOR, payload: { entryNumber: entry.number, source: 'advance', makerEmpId: DIRECTOR, requiredLevel: 1, ownerNotice: null } });
    await approveEntry(t, entry.id, OWNER);
  });

  it('a refused submit emits nothing (a closed month takes no entry)', async () => {
    await postEntry(t, { date: '2026-10-14', memo: 'October rent', lines: pair('3000.00') });
    await closeMonth(t, '2026-10');
    const before = (await eventsOf('ledger.entry.submitted')).length;
    const accounts = (await t.as(FINANCE).get(`${API}/accounts`).expect(200)).body as Array<{ code: string; id: string }>;
    const id = (code: string) => accounts.find((a) => a.code === code)!.id;
    const r = await t.as(FINANCE).post(`${API}/journal-entries`).send({ date: '2026-10-20', description: 'Late', submit: true, lines: [{ accountId: id('5200'), debit: '10' }, { accountId: id('1100'), credit: '10' }] }).expect(409);
    expect(r.body.code).toBe('period_closed');
    expect((await eventsOf('ledger.entry.submitted')).length).toBe(before);
  });

  it('finance.period.close_requested then finance.period.closed: the month, and who did each step', async () => {
    const requested = (await eventsOf('finance.period.close_requested')).filter((e) => e.payload.month === '2026-10');
    const closed = (await eventsOf('finance.period.closed')).filter((e) => e.payload.month === '2026-10');
    expect(requested).toEqual([{ actor: FINANCE, payload: { month: '2026-10', byEmpId: FINANCE } }]);
    expect(closed).toEqual([{ actor: DIRECTOR, payload: { month: '2026-10', byEmpId: DIRECTOR } }]);
    const at = async (type: string) => (await prisma.outboxEvent.findFirstOrThrow({ where: { type, payload: { path: ['month'], equals: '2026-10' } } })).occurredAt.getTime();
    expect(await at('finance.period.close_requested')).toBeLessThanOrEqual(await at('finance.period.closed'));
  });

  it('a rejected close request is not a closed month: only an approved close emits finance.period.closed', async () => {
    await postEntry(t, { date: '2026-07-10', memo: 'July rent', lines: pair('2000.00') });
    await postPayrollEntry(t, '2026-07');
    await t.as(FINANCE).post(`${API}/periods/2026-07/close`).expect(200);
    expect((await eventsOf('finance.period.close_requested')).some((e) => e.payload.month === '2026-07')).toBe(true);
    await t.as(DIRECTOR).post(`${API}/periods/2026-07/reject-close`).send({ reason: 'Check the July rent again' }).expect(200);
    expect((await eventsOf('finance.period.closed')).some((e) => e.payload.month === '2026-07')).toBe(false);
  });

  it('attendance.correction.requested: the person, the day and the routed approver, by Emp-ID', async () => {
    const asked = await t.as(DEV1).post(`${API}/attendance/corrections`).send({ date: '2026-10-12', checkIn: '09:05', reason: 'The gate reader was down' }).expect(201);
    const found = (await eventsOf('attendance.correction.requested')).filter((e) => e.payload.empId === DEV1 && e.payload.date === '2026-10-12');
    expect(found).toEqual([{ actor: DEV1, payload: { empId: DEV1, date: '2026-10-12', approverEmpId: DIRECTOR } }]);
    expect(JSON.stringify(found)).not.toContain(asked.body.id); // the correction's internal id is not in the event
    expect(JSON.stringify(found)).not.toMatch(UUID_IN_TEXT);
    // a second request for the same day is refused (one pending per day) and emits nothing more. Rule: a day with no session is an
    // "add a session" request and needs a check-in time (400 invalid_times, docs/ATTENDANCE-SESSIONS.md section 7), so the duplicate
    // carries both times (the same ordering on any work-day boundary); only then does the "one pending" check answer 409.
    const duplicate = await t.as(DEV1).post(`${API}/attendance/corrections`).send({ date: '2026-10-12', checkIn: '09:10', checkOut: '11:30', reason: 'The gate reader was down' }).expect(409);
    expect(duplicate.body.code).toBe('correction_pending');
    expect((await eventsOf('attendance.correction.requested')).filter((e) => e.payload.empId === DEV1)).toHaveLength(1);
  });

  it('no event holds an amount, a UUID in place of an Emp-ID, or an entry description', async () => {
    const all = JSON.stringify(
      await prisma.outboxEvent.findMany({ where: { type: { in: ['ledger.entry.submitted', 'finance.period.close_requested', 'finance.period.closed'] } }, select: { type: true, actor: true, payload: true } }),
    );
    expect(all).not.toMatch(/\d+\.\d{2}/);
    expect(all).not.toContain('Capital injected');
    expect(all).not.toMatch(UUID_IN_TEXT);
  });
});

// -------------------------------------------------------------------------------------------------- aging "as at" a day

describe('the aging report is "as at" the day asked for (a later payment does not count)', () => {
  const aging = async (date?: string) => (await t.as(FINANCE).get(`${API}/ledger/reports/ar-aging${date ? `?date=${date}` : ''}`).expect(200)).body as { items: Array<{ number: string; open: string; openBase: string; bucket: string; ageDays: number }>; total: string };
  const rowOf = (report: { items: Array<{ number: string }> }, number: string) => report.items.find((i) => i.number === number);

  it('an invoice paid on 2026-09-10 is unpaid as at 2026-09-05 and paid as at 2026-09-10', async () => {
    const paid = await makeInvoice(t, { issueDate: '2026-09-01', dueDate: '2026-09-30', amount: '700.00', partyName: 'Aging client A', pay: { date: '2026-09-10' } });
    const before = rowOf(await aging('2026-09-05'), paid.number);
    expect(before).toMatchObject({ open: '700.00', openBase: '700.00', bucket: '0-30', ageDays: 4 });
    expect(rowOf(await aging('2026-09-09'), paid.number)).toMatchObject({ open: '700.00' });
    expect(rowOf(await aging('2026-09-10'), paid.number)).toBeUndefined();
    expect(rowOf(await aging('2026-12-31'), paid.number)).toBeUndefined();
    expect(rowOf(await aging(), paid.number)).toBeUndefined(); // today: paid, as before
  });

  it('a part payment counts from its own day', async () => {
    const part = await makeInvoice(t, { issueDate: '2026-09-02', dueDate: '2026-09-30', amount: '1000.00', partyName: 'Aging client B', pay: { date: '2026-09-20', amount: '300.00' } });
    expect(rowOf(await aging('2026-09-19'), part.number)).toMatchObject({ open: '1000.00' });
    expect(rowOf(await aging('2026-09-20'), part.number)).toMatchObject({ open: '700.00' });
    expect(rowOf(await aging('2026-09-25'), part.number)).toMatchObject({ open: '700.00' });
    expect(rowOf(await aging(), part.number)).toMatchObject({ open: '700.00' });
    // the invoice's own status (today's view) is not changed by the "as at" rule
    const view = (await t.as(FINANCE).get(`${API}/invoices/${part.id}`).expect(200)).body;
    expect(view).toMatchObject({ status: 'part_paid', paid: '300.00', open: '700.00' });
  });

  it('the total of the report follows the day: both invoices open on 2026-09-05, only the rest of the second on 2026-09-15 and 2026-09-25', async () => {
    expect((await aging('2026-09-05')).total).toBe('1700.00');
    expect((await aging('2026-09-15')).total).toBe('1000.00');
    expect((await aging('2026-09-25')).total).toBe('700.00');
    for (const date of ['2026-09-05', '2026-09-15', '2026-09-25']) {
      const report = await aging(date);
      expect(report.total).toBe(report.items.reduce((sum, i) => sum.plus(i.openBase), dec(0)).toFixed(2));
    }
  });
});

// -------------------------------------------------------------------------------------------------- POST /activity/export

describe('POST /activity/export refuses finance, statement, sheet, ledger, payroll and audit data', () => {
  const post = (who: string, body: Record<string, unknown>) => t.as(who).post(`${API}/activity/export`).send(body);
  const refusedBy = (who: string) => prisma.auditLog.findMany({ where: { action: 'activity.export_refused', actor: { empId: who } }, orderBy: { occurredAt: 'asc' } });

  it('a finance dataset answers 403 export_not_recordable, is audited and recorded as a blocked attempt, and is not recorded as an export', async () => {
    await settle();
    const exportsBefore = await prisma.activityEvent.count({ where: { employee: { empId: DIRECTOR }, action: 'export', module: 'Ledger' } }); // the real ledger exports above
    expect(exportsBefore).toBeGreaterThanOrEqual(1);
    const r = await post(DIRECTOR, { rows: 1240, format: 'pdf', module: 'Ledger', dataset: 'General ledger' }).expect(403);
    expect(r.body.code).toBe('export_not_recordable');
    const audit = await refusedBy(DIRECTOR);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ outcome: 'denied', reason: 'export_not_recordable', targetType: 'activity_export', details: { family: 'ledger', module: 'Ledger', dataset: 'General ledger', format: 'pdf', rows: 1240 } });
    await settle();
    expect(await prisma.activityEvent.count({ where: { employee: { empId: DIRECTOR }, action: 'export', module: 'Ledger' } })).toBe(exportsBefore);
    const blocked = await prisma.activityEvent.findMany({ where: { employee: { empId: DIRECTOR }, action: 'blocked' }, orderBy: { occurredAt: 'desc' }, take: 1 });
    expect(blocked[0].details).toMatchObject({ route: 'POST /activity/export', status: 403, code: 'export_not_recordable' });
  });

  it('every family is refused, also under a harmless module label; the audit rows of one session are capped at five a minute', async () => {
    const attempts: Array<Record<string, unknown>> = [
      { rows: 10, format: 'csv', module: 'Tasks', dataset: 'Balance sheet' },
      { rows: 10, format: 'csv', module: 'Statements' },
      { rows: 10, format: 'xlsx', module: 'Spreadsheet' },
      { rows: 10, format: 'pdf', module: 'Payroll', dataset: 'Payroll run' },
      { rows: 10, format: 'csv', module: 'Audit' },
    ];
    for (const body of attempts) expect((await post(DIRECTOR, body).expect(403)).body.code).toBe('export_not_recordable');
    // seven refused attempts by this session in one minute (the first test, the five above and this one): all answer 403, but only
    // the first five write an audit row (a flood cannot fill the audit log)
    await post(DIRECTOR, { rows: 1, format: 'csv', module: 'Banking' }).expect(403);
    const audit = await refusedBy(DIRECTOR);
    expect(audit).toHaveLength(5);
    expect(audit.slice(1).map((a) => (a.details as { family: string }).family)).toEqual(['statements', 'statements', 'sheet', 'payroll']);
    // another person has their own allowance
    await post(FINANCE, { rows: 10, format: 'csv', module: 'Ledger' }).expect(403);
    expect(await refusedBy(FINANCE)).toHaveLength(1);
  });

  it('everything else is recorded as before (people lists, the activity search, no module at all)', async () => {
    const ok = await post(DIRECTOR, { rows: 50, format: 'xlsx', module: 'People', dataset: 'Staff list' }).expect(200);
    expect(ok.body).toEqual({ ok: true, recorded: true });
    await post(DIRECTOR, { rows: 120, format: 'xlsx' }).expect(200);
    await post(DIRECTOR, { rows: 30, format: 'csv', module: 'Activity', dataset: 'Activity search results' }).expect(200);
    await settle();
    const rows = await prisma.activityEvent.findMany({ where: { employee: { empId: DIRECTOR }, action: 'export', module: { in: ['People', 'Activity'] } }, orderBy: { occurredAt: 'asc' } });
    expect(rows.map((r) => r.description).sort()).toEqual(['Exported 120 rows of Activity data (XLSX)', 'Exported 30 rows of Activity search results (CSV)', 'Exported 50 rows of Staff list (XLSX)']);
    await t.as(null).post(`${API}/activity/export`).send({ rows: 1, format: 'csv' }).expect(401);
  });
});
