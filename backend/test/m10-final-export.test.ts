import { HttpException } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FINANCIAL_STATEMENT_CHECK_LABELS, FINANCIAL_STATEMENT_TYPES, type FinancialStatementView } from '@aceva/contracts';
import { ActivityRecorder } from '../src/activity/activity-recorder.service';
import { watermarkLine } from '../src/common/export/watermark';
import { dbRuleError, withDbRules } from '../src/common/db-rules';
import { dbDate } from '../src/common/pakistan-time';
import { OutboxDispatcher } from '../src/events/outbox-dispatcher.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { GOLDEN_MARK_FINAL, MARK_FINAL_ENTRIES } from '../src/statements/rules/golden-fixtures';
import { contentOf } from '../src/statements/rules/statement-compute';
import { contentHash } from '../src/statements/rules/statement-hash';
import { StatementsService } from '../src/statements/statements.service';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER, closeMonth, pair, postEntry } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { loadGolden, type GoldenBooks } from './m10-support';

/**
 * Module 10, task A3c: mark a statement FINAL and export statements and reports, through the real endpoints (design 4.13, 4.17, 5.2, 6.3,
 * 7; RECONCILIATION A.5, A.6, B8, B30). The books are the "mark final" dataset of design 4.19: September and October 2026 on the
 * development chart (share capital 500,000.00, two payroll entries of 30,000.00, service income 100,000.00). The story:
 *
 *   1. who may mark final (the Director only) and what is refused while the months are open or the chart is wrong;
 *   2. the Director marks the statements final, once: the row, the hash, the audit row (no figures), no confirm-again;
 *   3. the database refuses a final for an open month or a failing check even by direct insert;
 *   4. export: confirm again first, the Director and the Owner, the exact watermark, the file name, real numbers, the audit row and
 *      the activity row, the large-export alert, who gets 404, a person at level 4 holding the key gets 403, the page, USD on request;
 *   5. a reopen supersedes a final;
 *   6. hostile account names in files.
 * The dispatcher is not started here (no timers); `settle()` writes the activity buffer and delivers the alert events.
 */
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006';
const FROM = '2026-09-01';
const TO = '2026-10-31';
const RANGE = { from: FROM, to: TO };
const QS = `from=${FROM}&to=${TO}`;
const BOM = '﻿';
const NL = '\r\n';
const SIX_LABELS = [...Object.values(FINANCIAL_STATEMENT_CHECK_LABELS)];
const BAD_ROLE_CODE = '2200'; // salary payable: with no role, the cash flow loses its working-capital line (check 3 fails, check 1 still holds)

let t: TestApp;
let prisma: PrismaClient;
let recorder: ActivityRecorder;
let dispatcher: OutboxDispatcher;
let books: GoldenBooks;
let directorId = '';

/** Writes the activity buffer and delivers the outbox events it caused (the alert rules). */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await recorder.flush();
    await dispatcher.tick();
  }
}

const read = async (type: string, extra = '', who = DIRECTOR): Promise<FinancialStatementView> => {
  const res = await t.as(who).get(`${API}/statements/${type}?${QS}${extra}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as FinancialStatementView;
};
const lines = (v: FinancialStatementView) => v.sections.flatMap((s) => s.lines);
const amountOf = (v: FinancialStatementView, label: string) => lines(v).find((l) => l.label === label)?.amount;
const markFinal = (who: string, type: string, body: Record<string, unknown> = RANGE) => t.as(who).post(`${API}/statements/${type}/mark-final`).send(body);
const forgetStepUp = (empId: string) => prisma.session.updateMany({ where: { employee: { empId } }, data: { stepUpAt: null } });
const finals = (type?: string) => prisma.statementFinal.findMany({ where: type ? { statementType: type } : {}, orderBy: { markedAt: 'asc' } });
const auditOf = (action: string, extra: Record<string, unknown> = {}) =>
  prisma.auditLog.findMany({
    where: { action, ...extra },
    orderBy: { occurredAt: 'asc' },
    select: { targetType: true, targetId: true, outcome: true, reason: true, details: true, actor: { select: { empId: true } } },
  });
const deniedAt = (route: string, who: string) =>
  prisma.auditLog.findMany({ where: { action: 'access.denied', targetId: { contains: route }, actor: { empId: who } }, select: { reason: true, details: true } });
const reopen = async (month: string, reason: string) => {
  await t.stepUp(DIRECTOR);
  await t.as(DIRECTOR).post(`${API}/periods/${month}/reopen`).send({ reason }).expect(200);
};
const setRole = (who: string, code: string, statementRole: string | null, reason: string) =>
  t.as(who).patch(`${API}/accounts/${books.ids[code]}`).send({ statementRole, reason });
const csvRows = (text: string) => text.replace(BOM, '').split(NL);

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  // The large-export alert fires from 5 rows in this file (the default is 500).
  await prisma.systemSetting.upsert({ where: { section: 'alert-rules' }, update: { values: { outsideHours: false, largeExportRows: 5 } }, create: { section: 'alert-rules', values: { outsideHours: false, largeExportRows: 5 } } });
  await t.signInAll();
  recorder = t.app.get(ActivityRecorder);
  dispatcher = t.app.get(OutboxDispatcher);
  directorId = (await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } })).id;
  books = await loadGolden(t, { entries: MARK_FINAL_ENTRIES });
  await settle();
}, 300000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ------------------------------------------------------------------------------------------------------------------ who may mark final

describe('only the Director may mark a statement final', () => {
  it('the Owner, Finance, the CTO and a developer get 404 (a missing key answers 404 like every finance route); nothing is stored', async () => {
    for (const who of [OWNER, FINANCE, CTO, DEV1]) {
      const r = await markFinal(who, 'balance-sheet');
      expect([who, r.status, r.body.code]).toEqual([who, 404, 'not_found']);
    }
    for (const type of FINANCIAL_STATEMENT_TYPES) expect((await markFinal(OWNER, type)).status).toBe(404);
    expect(await finals()).toHaveLength(0);
    expect(await auditOf('statements.marked_final')).toHaveLength(0);
  });

  it('every refusal is audited as a denied access that names the missing key', async () => {
    for (const who of [OWNER, FINANCE]) {
      const rows = await deniedAt('mark-final', who);
      expect(rows.length, who).toBeGreaterThanOrEqual(1);
      for (const row of rows) expect([row.reason, row.details]).toEqual(['missing_permission', { missing: 'finance.close_approve' }]); // they hold statements.view, not the Director's key
    }
    for (const who of [CTO, DEV1]) expect((await deniedAt('mark-final', who))[0].details).toEqual({ missing: 'statements.view,finance.close_approve' });
  });

  it('nobody signed in gets 401', async () => {
    expect((await t.as(null).post(`${API}/statements/balance-sheet/mark-final`).send(RANGE)).status).toBe(401);
  });
});

describe('what the Director is refused while the months are open', () => {
  it('a word that is no statement is 400 not_a_statement (a report name, a typo)', async () => {
    for (const type of ['trial-balance', 'general-ledger', 'cash', 'x']) {
      const r = await markFinal(DIRECTOR, type);
      expect([type, r.status, r.body.code]).toEqual([type, 400, 'not_a_statement']);
    }
  });

  it('a range that cannot work is 400 invalid_range; a body that is not a range is the usual validation error', async () => {
    expect((await markFinal(DIRECTOR, 'balance-sheet', { from: TO, to: FROM })).body).toMatchObject({ statusCode: 400, code: 'invalid_range' });
    expect((await markFinal(DIRECTOR, 'balance-sheet', { from: '2010-01-01', to: '2026-10-31' })).body.code).toBe('invalid_range'); // more than 3,660 days
    for (const bad of [{ from: FROM }, { to: TO }, {}, { from: '2026-02-30', to: TO }, { from: 'x', to: TO }]) {
      const r = await markFinal(DIRECTOR, 'balance-sheet', bad);
      expect([r.status, r.body.message]).toEqual([400, 'Validation failed']);
    }
  });

  it('months that are not closed are 409 period_not_closed, with the list of months', async () => {
    const both = await markFinal(DIRECTOR, 'balance-sheet');
    expect(both.status).toBe(409);
    expect(both.body).toMatchObject({ statusCode: 409, code: 'period_not_closed', months: ['2026-09', '2026-10'] });
    expect(both.body.message).toContain('September 2026, October 2026');
    // a range with a month that has no row at all (never touched) is open too
    expect((await markFinal(DIRECTOR, 'income', { from: '2026-11-01', to: '2026-12-31' })).body).toMatchObject({ code: 'period_not_closed', months: ['2026-11', '2026-12'] });
    expect(await finals()).toHaveLength(0);
  });
});

// ------------------------------------------------------------------------------------------------------------------ a bad chart

describe('a bad chart refuses EVERY statement, not only the one that carries the failing check', () => {
  it('Finance removes the role of salary payable (2200) while the months are open; both months are closed by the people', async () => {
    const r = await setRole(FINANCE, BAD_ROLE_CODE, null, 'Test: an account with no statement role');
    expect([r.status, r.body.statementRole]).toEqual([200, null]);
    await closeMonth(t, '2026-09');
    await closeMonth(t, '2026-10');
  });

  it('check 3 fails on the cash flow (540,000.00 against 600,000.00) while the balance sheet still passes its own check', async () => {
    const cashFlow = await read('cash-flow');
    expect(cashFlow.checks).toEqual([
      { label: FINANCIAL_STATEMENT_CHECK_LABELS['cash-flow'], left: { label: 'Closing cash (cash flow)', amount: '540000.00' }, right: { label: 'Cash and bank (balance sheet)', amount: '600000.00' }, pass: false },
    ]);
    const balanceSheet = await read('balance-sheet');
    expect(balanceSheet.checks.map((c) => c.pass)).toEqual([true]); // the balance sheet carries check 1 only, and it holds
    expect(balanceSheet.warnings.map((w) => w.code)).toEqual(['unmapped_account']);
  });

  it('mark final is 409 checks_failed for the balance sheet and for each of the other four, and carries the six checks', async () => {
    for (const type of FINANCIAL_STATEMENT_TYPES) {
      const r = await markFinal(DIRECTOR, type);
      expect([type, r.status, r.body.code]).toEqual([type, 409, 'checks_failed']);
      const checks = r.body.checks as FinancialStatementView['checks'];
      expect(checks.map((c) => c.label)).toEqual(SIX_LABELS);
      expect(checks.map((c) => c.pass)).toEqual([true, true, false, true, true, true]);
      expect(checks[2]).toMatchObject({ left: { amount: '540000.00' }, right: { amount: '600000.00' } });
      expect(r.body.message).toContain(FINANCIAL_STATEMENT_CHECK_LABELS['cash-flow']);
    }
    expect(await finals()).toHaveLength(0);
    expect(await auditOf('statements.marked_final')).toHaveLength(0);
  });

  it('a whole closed month is refused as already_snapshot before any check is looked at', async () => {
    for (const [from, to] of [['2026-09-01', '2026-09-30'], ['2026-10-01', '2026-10-31']]) {
      const r = await markFinal(DIRECTOR, 'balance-sheet', { from, to });
      expect([r.status, r.body.code]).toEqual([409, 'already_snapshot']);
    }
  });

  it('the people repair the chart: the Director reopens both months, Finance sets the role back, both months are closed again', async () => {
    await reopen('2026-09', 'The chart of September and October needs a role');
    await reopen('2026-10', 'The chart of September and October needs a role');
    expect((await markFinal(DIRECTOR, 'balance-sheet')).body).toMatchObject({ code: 'period_not_closed', months: ['2026-09', '2026-10'] });
    const r = await setRole(FINANCE, BAD_ROLE_CODE, 'salary_payable', 'Test: the role is back');
    expect([r.status, r.body.statementRole]).toEqual([200, 'salary_payable']);
    await closeMonth(t, '2026-09');
    await closeMonth(t, '2026-10');
    expect((await read('cash-flow')).checks.every((c) => c.pass)).toBe(true);
  });
});

// ------------------------------------------------------------------------------------------------------------------ marked final

describe('the Director marks the statements final', () => {
  it('needs NO confirm-again: with no recent confirmation the balance sheet is marked final (200), the session never confirmed', async () => {
    await forgetStepUp(DIRECTOR);
    const r = await markFinal(DIRECTOR, 'balance-sheet');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const sessions = await prisma.session.findMany({ where: { employee: { empId: DIRECTOR }, revokedAt: null }, select: { stepUpAt: true } });
    expect(sessions.every((s) => s.stepUpAt === null)).toBe(true);
    expect(await auditOf('access.denied', { reason: 'step_up_required', targetType: 'statement' })).toHaveLength(0);
  });

  it('the answer is the statement as the read shows it: final, by the Director, when, with its integrity and the golden figures', async () => {
    const view = await read('balance-sheet');
    expect(view).toMatchObject({ type: 'balance-sheet', from: FROM, to: TO, status: 'final', finalBy: DIRECTOR, currency: 'PKR', rate: '1.000000', warnings: [] });
    expect(view.finalAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(view.integrity).toEqual({ sha256: expect.stringMatching(/^[0-9a-f]{64}$/), verified: true, liveMatches: true });
    expect(view.notice).toBeUndefined();
    expect(amountOf(view, 'Total assets')).toBe(GOLDEN_MARK_FINAL.balanceSheet.totals.assets);
    expect(amountOf(view, 'Total liabilities')).toBe(GOLDEN_MARK_FINAL.balanceSheet.totals.liabilities);
    expect(amountOf(view, 'Total equity')).toBe(GOLDEN_MARK_FINAL.balanceSheet.totals.equity);
    expect(view.checks.every((c) => c.pass)).toBe(true);
    // the five other statements of the same range are not final until the Director marks each of them
    expect((await read('income')).status).toBe('draft');
  });

  it('the mark-final request itself answered with that same statement', async () => {
    const [row] = await finals('balance-sheet');
    const again = await read('balance-sheet');
    expect(again.integrity?.sha256).toBe(row.contentSha256);
    expect(again.finalAt).toBe(row.markedAt.toISOString());
  });

  it('exactly one row: PKR content, its SHA-256, the finance-year start month, no USD rate (none was saved), the Director', async () => {
    const rows = await finals();
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row).toMatchObject({ statementType: 'balance-sheet', financeYearStartMonth: 7, usdRate: null, usdRateDate: null, markedBy: directorId });
    expect([row.fromDate.toISOString().slice(0, 10), row.toDate.toISOString().slice(0, 10)]).toEqual([FROM, TO]);
    const content = row.content as { sections: FinancialStatementView['sections']; checks: FinancialStatementView['checks'] };
    expect(Object.keys(content).sort()).toEqual(['checks', 'sections']);
    expect(content.checks).toHaveLength(1);
    expect(content.checks[0]).toMatchObject({ label: FINANCIAL_STATEMENT_CHECK_LABELS['balance-sheet'], pass: true });
    expect(content.sections.flatMap((s) => s.lines).find((l) => l.label === 'Total assets')?.amount).toBe('600000.00'); // PKR strings
    expect(row.contentSha256).toBe(contentHash({ type: 'balance-sheet', from: FROM, to: TO, financeYearStartMonth: 7, sections: content.sections, checks: content.checks }));
  });

  it('writes one audit row: the Director, the target, { sha256, checksPassed, count } and not one figure', async () => {
    const rows = await auditOf('statements.marked_final');
    expect(rows).toHaveLength(1);
    const [row] = await finals();
    expect(rows[0]).toMatchObject({ targetType: 'statement', targetId: `balance-sheet:${FROM}..${TO}`, outcome: 'success', actor: { empId: DIRECTOR } });
    expect(rows[0].details).toEqual({ sha256: row.contentSha256, checksPassed: SIX_LABELS, count: 6 });
    const text = JSON.stringify(rows);
    for (const secret of ['600000', '540000', '500000', '60000', '40000', '100000', '30000']) expect(text, secret).not.toContain(secret);
    expect(text).not.toMatch(/\d+\.\d{2}/);
  });

  it('is one activity record: approved, in Statements, in words and with no amount', async () => {
    await settle();
    const events = await prisma.activityEvent.findMany({ where: { employee: { empId: DIRECTOR }, module: 'Statements', action: 'approve' } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ description: 'Marked the balance-sheet statement final', financeLinked: true });
    expect(events[0].details).toMatchObject({ route: 'POST /statements/:type/mark-final' });
  });

  it('the other four statements can each be marked final; each has its own row and audit row', async () => {
    for (const type of ['income', 'cash-flow', 'equity', 'comprehensive']) {
      const r = await markFinal(DIRECTOR, type);
      expect([type, r.status]).toEqual([type, 200]);
      expect((await read(type)).status).toBe('final');
    }
    expect((await finals()).map((f) => f.statementType).sort()).toEqual([...FINANCIAL_STATEMENT_TYPES].sort());
    expect(await auditOf('statements.marked_final')).toHaveLength(5);
    const cash = await read('cash-flow');
    expect(amountOf(cash, 'Net increase in cash')).toBe(GOLDEN_MARK_FINAL.cashFlow.netChange);
  });

  it('a second mark of the same statement and range is 409 already_final: nothing new is stored', async () => {
    for (const type of FINANCIAL_STATEMENT_TYPES) {
      const r = await markFinal(DIRECTOR, type);
      expect([type, r.status, r.body.code]).toEqual([type, 409, 'already_final']);
    }
    expect(await finals()).toHaveLength(5);
    expect(await auditOf('statements.marked_final')).toHaveLength(5);
  });

  it('a different range is a different final (and a whole closed month is still refused)', async () => {
    const r = await markFinal(DIRECTOR, 'balance-sheet', { from: '2026-09-02', to: TO });
    expect([r.status, r.body.code]).toEqual([200, undefined]);
    expect((await finals('balance-sheet')).map((f) => f.fromDate.toISOString().slice(0, 10))).toEqual([FROM, '2026-09-02']);
    expect((await markFinal(DIRECTOR, 'balance-sheet', { from: '2026-09-01', to: '2026-09-30' })).body.code).toBe('already_snapshot');
  });

  it('a whole closed month is already a snapshot: once the snapshot consumer has stored it, the read shows status snapshot and mark final stays refused with already_snapshot', async () => {
    await settle(); // the consumer `statements.snapshot` handles the close events of both months
    const finalsBefore = (await finals()).length;
    const marksBefore = (await auditOf('statements.marked_final')).length;
    for (const [month, from, to] of [['2026-09', '2026-09-01', '2026-09-30'], ['2026-10', '2026-10-01', '2026-10-31']]) {
      const rows = await prisma.statementSnapshot.findMany({ where: { month } });
      expect(rows.map((r) => r.statementType).sort(), month).toEqual([...FINANCIAL_STATEMENT_TYPES].sort());
      expect(new Set(rows.map((r) => r.version)).size, month).toBe(1); // one version, the month's current close
      for (const type of FINANCIAL_STATEMENT_TYPES) {
        const res = await t.as(DIRECTOR).get(`${API}/statements/${type}?from=${from}&to=${to}`);
        expect([month, type, res.status, res.body.status, res.body.notice], JSON.stringify(res.body)).toEqual([month, type, 200, 'snapshot', undefined]);
        const refused = await markFinal(DIRECTOR, type, { from, to });
        expect([month, type, refused.status, refused.body.code]).toEqual([month, type, 409, 'already_snapshot']);
      }
    }
    expect(await finals()).toHaveLength(finalsBefore);
    expect(await auditOf('statements.marked_final')).toHaveLength(marksBefore);
  });

  it('mark final of a whole closed month that has a snapshot: the Director is told it is already saved as the snapshot; the Owner and Finance get 404 first; nothing is stored', async () => {
    const stored = await prisma.statementSnapshot.count({ where: { month: '2026-09' } });
    expect(stored).toBeGreaterThan(0);
    const range = { from: '2026-09-01', to: '2026-09-30' };
    const refused = await markFinal(DIRECTOR, 'income', range);
    expect([refused.status, refused.body.code]).toEqual([409, 'already_snapshot']);
    expect(refused.body.message).toMatch(/already saved as the snapshot/);
    for (const who of [OWNER, FINANCE]) expect((await markFinal(who, 'income', range)).status).toBe(404);
    expect(await prisma.statementSnapshot.count({ where: { month: '2026-09' } })).toBe(stored); // marking changed nothing
  });
});

// ------------------------------------------------------------------------------------------------------------------ the database triggers

describe('the database refuses a final that the service would never store, even by direct insert', () => {
  const insert = async (over: { from: string; to: string; checks?: unknown; sections?: unknown; noChecks?: boolean }) =>
    prisma.statementFinal.create({
      data: {
        statementType: 'income',
        fromDate: dbDate(over.from),
        toDate: dbDate(over.to),
        financeYearStartMonth: 7,
        content: JSON.parse(JSON.stringify(over.noChecks ? { sections: [] } : { sections: over.sections ?? [], checks: over.checks ?? [{ label: 'x', pass: true }] })),
        contentSha256: 'a'.repeat(64),
        markedBy: directorId,
      },
    });

  it('a month that is not closed (never touched, or open) is refused: period_not_closed', async () => {
    await expect(insert({ from: '2026-11-01', to: '2026-11-30' })).rejects.toThrow(/\(period_not_closed\)/);
    await expect(insert({ from: '2026-10-01', to: '2026-11-30' })).rejects.toThrow(/\(period_not_closed\)/); // October closed, November not
  });

  it('a failing check, or no list of checks at all, is refused: checks_failed', async () => {
    await expect(insert({ from: FROM, to: TO, checks: [{ label: 'x', pass: true }, { label: 'y', pass: false }] })).rejects.toThrow(/\(checks_failed\)/);
    await expect(insert({ from: FROM, to: TO, checks: [{ label: 'x' }] })).rejects.toThrow(/\(checks_failed\)/);
    await expect(insert({ from: FROM, to: TO, noChecks: true })).rejects.toThrow(/\(checks_failed\)/);
  });

  it('the db-rules mapper answers both refusals with the same 409 codes as the service', async () => {
    const open = await withDbRules(() => insert({ from: '2026-11-01', to: '2026-11-30' })).catch((e: unknown) => e);
    expect(open).toBeInstanceOf(HttpException);
    expect([(open as HttpException).getStatus(), (open as HttpException).getResponse()]).toEqual([409, expect.objectContaining({ code: 'period_not_closed' })]);
    const failing = await withDbRules(() => insert({ from: FROM, to: TO, checks: [{ label: 'y', pass: false }] })).catch((e: unknown) => e);
    expect([(failing as HttpException).getStatus(), (failing as HttpException).getResponse()]).toEqual([409, expect.objectContaining({ code: 'checks_failed' })]);
    expect(dbRuleError(new Error('something else'))).toBeNull();
  });

  it('nothing was stored by the refused inserts, and a stored final can never be changed or deleted', async () => {
    expect(await finals()).toHaveLength(6);
    await expect(prisma.$executeRaw`UPDATE statement_finals SET content_sha256 = ${'b'.repeat(64)}`).rejects.toThrow();
    await expect(prisma.$executeRaw`DELETE FROM statement_finals`).rejects.toThrow();
    await expect(prisma.$executeRaw`TRUNCATE statement_finals`).rejects.toThrow();
    expect(await finals()).toHaveLength(6);
  });
});

// ------------------------------------------------------------------------------------------------------------------ export

describe('export: confirm again comes first, and nothing is built without it', () => {
  const url = `${API}/statements/balance-sheet/export?${QS}`;

  it('the Director without a recent confirmation gets 403 step_up_required; the books are never read for the file', async () => {
    await forgetStepUp(DIRECTOR);
    const build = vi.spyOn(t.app.get(StatementsService), 'build');
    const buildReport = vi.spyOn(t.app.get(StatementsService), 'buildReport');
    try {
      const r = await t.as(DIRECTOR).get(url);
      expect([r.status, r.body.code]).toEqual([403, 'step_up_required']);
      expect(build).not.toHaveBeenCalled();
      expect(buildReport).not.toHaveBeenCalled();
    } finally {
      build.mockRestore();
      buildReport.mockRestore();
    }
    // nothing of the statement was returned
    const r2 = await t.as(DIRECTOR).get(url);
    expect(JSON.stringify(r2.body)).not.toMatch(/Total assets|600000|Salary payable/);
    expect(r2.headers['content-type']).toMatch(/application\/json/);
  });

  it('the refusal is audited as a denied attempt that names the action; no export was written', async () => {
    const denied = await auditOf('access.denied', { reason: 'step_up_required', targetType: 'statement', actor: { empId: DIRECTOR } });
    expect(denied).toHaveLength(2); // the two requests above
    for (const row of denied) {
      expect(row).toMatchObject({ outcome: 'denied', targetType: 'statement', targetId: `balance-sheet:${FROM}..${TO}`, details: { attempted: 'statements.export' } });
    }
    expect(await auditOf('statements.exported')).toHaveLength(0);
    expect((await prisma.activityEvent.count({ where: { action: 'export', module: 'Statements' } }))).toBe(0);
  });

  it('a range that cannot work is 400 invalid_range BEFORE anybody is asked to confirm again', async () => {
    const before = (await auditOf('access.denied', { reason: 'step_up_required', targetType: 'statement' })).length;
    const r = await t.as(DIRECTOR).get(`${API}/statements/balance-sheet/export?from=${TO}&to=${FROM}`);
    expect([r.status, r.body.code]).toEqual([400, 'invalid_range']);
    expect((await auditOf('access.denied', { reason: 'step_up_required', targetType: 'statement' })).length).toBe(before);
  });

  it('a type that is not a statement, and a bad format or currency, are the usual validation errors', async () => {
    await t.stepUp(DIRECTOR);
    expect((await t.as(DIRECTOR).get(`${API}/statements/trial-balance/export?${QS}`)).status).toBe(400);
    expect((await t.as(DIRECTOR).get(`${API}/statements/balance-sheet/export?${QS}&format=xlsx`)).status).toBe(400);
    expect((await t.as(DIRECTOR).get(`${API}/statements/balance-sheet/export?${QS}&format=pdf`)).status).toBe(400);
    expect((await t.as(DIRECTOR).get(`${API}/statements/balance-sheet/export?${QS}&currency=EUR`)).status).toBe(400);
    expect(await auditOf('statements.exported')).toHaveLength(0);
  });
});

describe('export: the Director after confirming again', () => {
  const url = `${API}/statements/balance-sheet/export?${QS}`;
  let csv = '';
  let rows = 0;
  let disposition = '';

  it('is a CSV download: the headers, the byte-order mark, the exact HIGHLY CONFIDENTIAL watermark as the first line, in PKR', async () => {
    await t.stepUp(DIRECTOR);
    const before = t.clock.now();
    const r = await t.as(DIRECTOR).get(url);
    const after = t.clock.now();
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(r.headers['content-disposition']).toBe(`attachment; filename="statements-balance-sheet-${FROM}-${TO}-HIGHLY-CONFIDENTIAL.csv"`);
    disposition = r.headers['content-disposition'];
    expect(r.headers['cache-control']).toBe('private, no-store');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    csv = r.text;
    expect(csv.startsWith(BOM)).toBe(true);
    const first = csvRows(csv)[0];
    expect(first).toMatch(/^"HIGHLY CONFIDENTIAL, exported by ACV-0003 on \d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2} \(Pakistan time\)"$/);
    expect([before, after].map((d) => `"${watermarkLine(DIRECTOR, d, 'highly_confidential')}"`)).toContain(first); // the minute may change between the two clock reads
    expect(csvRows(csv)[1]).toBe(`Balance sheet,As at ${TO},PKR`); // PKR by default
    expect(csv).not.toMatch(/converted at/);
  });

  it('the file name has no space, slash or quote, only letters, digits and hyphens, and ends in the class word', () => {
    const name = /^attachment; filename="([^"]*)"$/.exec(disposition)![1];
    expect(name).toMatch(/^[A-Za-z0-9-]+\.csv$/);
    expect(name).not.toMatch(/[\s/\\"']/);
    expect(name.endsWith('-HIGHLY-CONFIDENTIAL.csv')).toBe(true);
  });

  it('holds the final figures as real numbers (no separators, no apostrophe), the checks and the status', async () => {
    const all = csvRows(csv);
    expect(all.slice(2, 4)).toEqual(['Line,Code,Amount', 'Assets,,']);
    for (const line of ['Total assets,,600000.00', 'Total liabilities,,60000.00', 'Total equity,,540000.00', 'Total liabilities and equity,,600000.00', 'Salary payable,2200,60000.00', 'Share capital,3100,500000.00', 'Profit for the current year,,40000.00']) {
      expect(all, line).toContain(line);
    }
    const body = all.slice(3, all.indexOf(''));
    for (const row of body) expect(row.slice(row.lastIndexOf(',') + 1), row).toMatch(/^(-?\d+\.\d{2})?$/);
    expect(all).toContain(`${FINANCIAL_STATEMENT_CHECK_LABELS['balance-sheet']},600000.00,600000.00,Pass`);
    expect(all.find((l) => l.startsWith('Status,'))).toMatch(/^Status,Final \(marked by ACV-0003 on \d{4}-\d{2}-\d{2}\)$/);
    rows = lines(await read('balance-sheet')).length;
    expect(rows).toBeGreaterThanOrEqual(8);
  });

  it('writes one audit row: format, rows, currency and status, and never the data', async () => {
    const written = await auditOf('statements.exported');
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ targetType: 'statement', targetId: `balance-sheet:${FROM}..${TO}`, outcome: 'success', actor: { empId: DIRECTOR } });
    expect(written[0].details).toEqual({ format: 'csv', rows, currency: 'PKR', status: 'final' });
    const text = JSON.stringify(written);
    for (const secret of ['Total assets', 'Salary payable', 'Share capital', '600000', '540000', '500000', 'Service income']) expect(text, secret).not.toContain(secret);
  });

  it('is one activity record with the row count, and the large-export alert fires at the threshold (5 rows here)', async () => {
    await settle();
    const events = await prisma.activityEvent.findMany({ where: { employee: { empId: DIRECTOR }, action: 'export', module: 'Statements' } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ financeLinked: true, target: `statement balance-sheet:${FROM}..${TO}`, description: `Exported ${rows} rows of statement (CSV)` });
    expect(events[0].details).toMatchObject({ rows, format: 'csv', route: 'GET /statements/:type/export' });
    const alerts = await prisma.securityAlert.findMany({ where: { employee: { empId: DIRECTOR }, kind: 'large_export' } });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ rule: 'Large export of finance data', details: `${rows} rows exported from Statements.` });
  });

  it('the printable page: the headers (CSP, no cache, no sniffing), the watermark in the header and the footer, no script', async () => {
    const r = await t.as(DIRECTOR).get(`${url}&format=html`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(r.headers['content-security-policy']).toBe("default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['cache-control']).toBe('private, no-store');
    expect(r.headers['content-disposition']).toBe(`inline; filename="statements-balance-sheet-${FROM}-${TO}-HIGHLY-CONFIDENTIAL.html"`);
    const wm = /<header class="watermark">([^<]*)<\/header>/.exec(r.text)![1];
    expect(wm).toMatch(/^HIGHLY CONFIDENTIAL, exported by ACV-0003 on /);
    expect(r.text).toContain(`<footer class="print-footer">${wm}</footer>`);
    expect(r.text).not.toContain('<script');
    expect(r.text).toContain('600,000.00');
    expect((await auditOf('statements.exported')).map((a) => (a.details as { format: string }).format)).toEqual(['csv', 'html']);
  });

  it('a statement that is only a draft says so; the status is in the audit row', async () => {
    const r = await t.as(DIRECTOR).get(`${API}/statements/income/export?from=2026-09-02&to=${TO}`);
    expect(r.status).toBe(200);
    expect(csvRows(r.text).find((l) => l.startsWith('Status,'))).toBe('Status,Draft (live figures)');
    const last = (await auditOf('statements.exported')).pop()!;
    expect(last.details).toMatchObject({ format: 'csv', currency: 'PKR', status: 'draft' });
  });
});

describe('export: the Owner, the reports, USD, and the rows of the alert', () => {
  it('the Owner (level 1) must confirm again too; then exports a small report (one row): the first line carries ACV-0001, and no alert is raised below the threshold', async () => {
    const small = `${API}/reports/tax-payable/export?${QS}`;
    expect((await t.as(OWNER).get(small)).body.code).toBe('step_up_required');
    expect(await auditOf('statements.exported', { actor: { empId: OWNER } })).toHaveLength(0);
    await t.stepUp(OWNER);
    const r = await t.as(OWNER).get(small);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(csvRows(r.text)[0]).toMatch(/^"HIGHLY CONFIDENTIAL, exported by ACV-0001 on /);
    const written = await auditOf('statements.exported', { actor: { empId: OWNER } });
    expect(written).toHaveLength(1);
    expect(written[0].details).toEqual({ format: 'csv', rows: 1, currency: 'PKR', status: 'draft' }); // 1 row is below the threshold of 5
    await settle();
    expect(await prisma.securityAlert.count({ where: { employee: { empId: OWNER }, kind: 'large_export' } })).toBe(0);
  });

  it('the Owner exports the balance sheet (8 or more rows): the large-export alert is raised for the Owner too', async () => {
    const r = await t.as(OWNER).get(`${API}/statements/balance-sheet/export?${QS}`);
    expect(r.status).toBe(200);
    expect(csvRows(r.text).find((l) => l.startsWith('Status,'))).toMatch(/^Status,Final \(marked by ACV-0003 on /); // the Owner sees the Director's final
    await settle();
    expect(await prisma.securityAlert.count({ where: { employee: { empId: OWNER }, kind: 'large_export' } })).toBe(1);
  });

  it('a report is exported the same way: its own file name, the watermark, the table, the audit target "report"', async () => {
    const r = await t.as(OWNER).get(`${API}/reports/trial-balance/export?${QS}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.headers['content-disposition']).toBe(`attachment; filename="reports-trial-balance-${FROM}-${TO}-HIGHLY-CONFIDENTIAL.csv"`);
    const all = csvRows(r.text);
    expect(all[0]).toMatch(/^"HIGHLY CONFIDENTIAL, exported by ACV-0001 on /);
    expect(all[1]).toBe(`Trial balance,As at ${TO},PKR`);
    expect(all).toContain('1100,Bank: PKR current account (development),600000.00,');
    const written = await auditOf('statements.exported', { targetType: 'report', targetId: { startsWith: 'trial-balance' } });
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ targetId: `trial-balance:${FROM}..${TO}`, actor: { empId: OWNER }, details: { format: 'csv', currency: 'PKR', status: 'draft' } });
  });

  it('the general ledger needs an account (400 account_required, after the confirmation); nothing is written for it', async () => {
    const before = (await auditOf('statements.exported')).length;
    const r = await t.as(OWNER).get(`${API}/reports/general-ledger/export?${QS}`);
    expect([r.status, r.body.code]).toEqual([400, 'account_required']);
    expect((await auditOf('statements.exported')).length).toBe(before);
    const ok = await t.as(OWNER).get(`${API}/reports/general-ledger/export?${QS}&accountId=${books.ids['1100']}`);
    expect(ok.status).toBe(200);
    expect(csvRows(ok.text)[1]).toBe(`General ledger,${FROM} to ${TO},PKR`);
  });

  it('USD is only on request: with no rate saved it is 400 rate_missing and nothing is exported; with a rate the file states it', async () => {
    const url = `${API}/statements/balance-sheet/export?${QS}&currency=USD`;
    const before = (await auditOf('statements.exported')).length;
    expect((await t.as(OWNER).get(url)).body.code).toBe('rate_missing');
    expect((await auditOf('statements.exported')).length).toBe(before);
    await t.as(FINANCE).post(`${API}/exchange-rates`).send({ date: TO, rate: '281' }).expect(201);
    const r = await t.as(OWNER).get(url);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.headers['content-disposition']).toBe(`attachment; filename="statements-balance-sheet-${FROM}-${TO}-usd-HIGHLY-CONFIDENTIAL.csv"`);
    const all = csvRows(r.text);
    expect(all[1]).toBe(`Balance sheet,As at ${TO},USD,converted at 281.000000 PKR per USD (rate of ${TO})`);
    expect(all).toContain('Total assets,,2135.23'); // 600,000.00 / 281
    expect((await auditOf('statements.exported', { actor: { empId: OWNER } })).pop()!.details).toMatchObject({ currency: 'USD', status: 'final' });
    // the PKR file of the same statement is unchanged by the saved rate
    const pkr = await t.as(OWNER).get(`${API}/statements/balance-sheet/export?${QS}`);
    expect(csvRows(pkr.text)).toContain('Total assets,,600000.00');
    expect(csvRows(pkr.text)[1]).toBe(`Balance sheet,As at ${TO},PKR`);
  });
});

describe('export: who is refused', () => {
  it('Finance, the CTO and a developer have no export key: 404 on both routes, audited as a refused access, nothing exported', async () => {
    const before = (await auditOf('statements.exported')).length;
    for (const who of [FINANCE, CTO, DEV1]) {
      for (const path of ['statements/balance-sheet', 'reports/trial-balance']) {
        const r = await t.as(who).get(`${API}/${path}/export?${QS}`);
        expect([who, path, r.status, r.body.code]).toEqual([who, path, 404, 'not_found']);
      }
      const denied = await deniedAt('/export', who);
      expect(denied.length, who).toBe(2);
      expect(denied[0].reason).toBe('missing_permission');
    }
    expect((await deniedAt('/export', FINANCE))[0].details).toEqual({ missing: 'statements.export' });
    expect((await deniedAt('/export', CTO))[0].details).toEqual({ missing: 'statements.view,statements.export' });
    expect((await auditOf('statements.exported')).length).toBe(before);
  });

  it('nobody signed in gets 401', async () => {
    expect((await t.as(null).get(`${API}/statements/balance-sheet/export?${QS}`)).status).toBe(401);
  });

  it('a person at level 4 who somehow holds the key is refused 403 export_level_not_allowed, before any confirm-again, and it is audited', async () => {
    const duty = await prisma.duty.findUniqueOrThrow({ where: { key: 'finance' } });
    const permission = await prisma.permission.findUniqueOrThrow({ where: { key: 'statements.export' } });
    await prisma.dutyPermission.create({ data: { dutyId: duty.id, permissionId: permission.id } });
    try {
      await forgetStepUp(FINANCE);
      const before = (await auditOf('statements.exported')).length;
      for (const path of ['statements/balance-sheet', 'reports/trial-balance']) {
        const r = await t.as(FINANCE).get(`${API}/${path}/export?${QS}`);
        expect([path, r.status, r.body.code]).toEqual([path, 403, 'export_level_not_allowed']); // not step_up_required: the level is checked first
        expect(JSON.stringify(r.body)).not.toMatch(/Total|600000/);
      }
      const denied = await auditOf('access.denied', { reason: 'export_level_not_allowed' });
      expect(denied).toHaveLength(2);
      expect(denied[0]).toMatchObject({ outcome: 'denied', targetType: 'statement', targetId: `balance-sheet:${FROM}..${TO}`, details: { attempted: 'statements.export', level: 4 }, actor: { empId: FINANCE } });
      expect(denied[1]).toMatchObject({ targetType: 'report', targetId: `trial-balance:${FROM}..${TO}` });
      // the rule now lives in ExportRecorder.begin and the service no longer repeats it: one audit row per refusal, and nobody was asked to confirm
      expect(await auditOf('access.denied', { reason: 'step_up_required', actor: { empId: FINANCE } })).toHaveLength(0);
      expect((await auditOf('statements.exported')).length).toBe(before);
      // even after confirming again the level still refuses
      await t.stepUp(FINANCE);
      expect((await t.as(FINANCE).get(`${API}/statements/balance-sheet/export?${QS}`)).body.code).toBe('export_level_not_allowed');
    } finally {
      await prisma.dutyPermission.delete({ where: { dutyId_permissionId: { dutyId: duty.id, permissionId: permission.id } } });
    }
    expect((await t.as(FINANCE).get(`${API}/statements/balance-sheet/export?${QS}`)).status).toBe(404); // the key is gone again
  });
});

// ------------------------------------------------------------------------------------------------------------------ a reopen supersedes a final

describe('a reopen supersedes a final', () => {
  it('after the Director reopens September the same request is a draft with a notice, and a new mark is refused until it is closed again', async () => {
    expect((await read('income')).status).toBe('final');
    await reopen('2026-09', 'A September supplier invoice is missing');
    const v = await read('income');
    expect(v.status).toBe('draft');
    expect(v.finalBy).toBeUndefined();
    expect(v.integrity).toBeUndefined();
    expect(v.notice).toMatch(/^This range was marked final on .*, but September 2026 was reopened on .*\. These figures are live until every month is closed again and the statement is marked final again\.$/);
    expect((await markFinal(DIRECTOR, 'income')).body).toMatchObject({ code: 'period_not_closed', months: ['2026-09'] });
    // an export of it says draft
    await t.stepUp(DIRECTOR);
    const r = await t.as(DIRECTOR).get(`${API}/statements/income/export?${QS}`);
    expect(csvRows(r.text).find((l) => l.startsWith('Status,'))).toBe('Status,Draft (live figures)');
  });

  it('once both months are closed again the statement may be marked final again: a second row for the same range', async () => {
    await closeMonth(t, '2026-09');
    expect((await read('income')).status).toBe('draft'); // the old final stays superseded
    const r = await markFinal(DIRECTOR, 'income');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const now = await read('income');
    expect(now).toMatchObject({ status: 'final', finalBy: DIRECTOR });
    expect(await finals('income')).toHaveLength(2);
    expect((await markFinal(DIRECTOR, 'income')).body.code).toBe('already_final');
    expect(await auditOf('statements.marked_final', { targetId: `income:${FROM}..${TO}` })).toHaveLength(2);
  });
});

// ------------------------------------------------------------------------------------------------------------------ hostile names

describe('an account name that is an attack is harmless in the files', () => {
  const SCRIPT = '<script>alert("x")</script>';
  const FORMULA = "=cmd|' /C calc'!A0";
  const august = { from: '2026-08-01', to: '2026-08-31' };

  it('two expense accounts with hostile names carry August entries', async () => {
    for (const [code, name] of [['5901', SCRIPT], ['5902', FORMULA]]) {
      const created = await t.as(FINANCE).post(`${API}/accounts`).send({ code, name, group: 'expense' });
      expect([code, created.status]).toEqual([code, 201]);
    }
    await postEntry(t, { date: '2026-08-12', memo: 'Hostile test one', lines: pair('1111.00', '5901', '1100') });
    await postEntry(t, { date: '2026-08-13', memo: 'Hostile test two', lines: pair('2222.00', '5902', '1100') });
  });

  it('CSV: the formula is neutralised (a leading apostrophe) and no cell starts with = + - or @; the amounts stay numbers', async () => {
    await t.stepUp(DIRECTOR);
    const r = await t.as(DIRECTOR).get(`${API}/statements/income/export?from=${august.from}&to=${august.to}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.text).toContain(`'${FORMULA},5902,-2222.00`);
    expect(r.text).toContain('"<script>alert(""x"")</script>",5901,-1111.00');
    for (const row of csvRows(r.text)) for (const cell of row.split(',')) expect(cell, row).not.toMatch(/^[=+@]/);
    expect(r.text).not.toMatch(/(^|,)=cmd/m);
  });

  it('HTML: every character of the names is escaped, the apostrophes too; nothing can run', async () => {
    const r = await t.as(DIRECTOR).get(`${API}/statements/income/export?from=${august.from}&to=${august.to}&format=html`);
    expect(r.status).toBe(200);
    expect(r.text).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
    expect(r.text).toContain('=cmd|&#39; /C calc&#39;!A0');
    expect(r.text).not.toContain('<script');
    expect(r.text).not.toContain('alert("x")');
  });
});

// ------------------------------------------------------------------------------------------------------------------ two marks at the same moment

describe('two marks of the same statement and range at the same moment store ONE final', () => {
  const countOf = (type: string, from: string) => prisma.statementFinal.count({ where: { statementType: type, fromDate: dbDate(from), toDate: dbDate(TO) } });

  it('two concurrent calls: exactly one answers 200 and one answers 409 already_final; one row and one audit row', async () => {
    const range = { from: '2026-09-03', to: TO };
    expect(await countOf('equity', range.from)).toBe(0);
    const answers = await Promise.all([markFinal(DIRECTOR, 'equity', range), markFinal(DIRECTOR, 'equity', range)]);
    expect(answers.map((a) => a.status)).toHaveLength(2);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(answers.find((a) => a.status === 409)!.body.code).toBe('already_final');
    expect(await countOf('equity', range.from)).toBe(1);
    expect(await auditOf('statements.marked_final', { targetId: `equity:${range.from}..${range.to}` })).toHaveLength(1);
  });

  it('six at once (a double click, two tabs and more): still exactly one 200, five 409 already_final, one row', async () => {
    const range = { from: '2026-09-04', to: TO };
    const answers = await Promise.all(Array.from({ length: 6 }, () => markFinal(DIRECTOR, 'comprehensive', range)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409, 409, 409, 409]);
    for (const a of answers.filter((x) => x.status === 409)) expect(a.body.code).toBe('already_final');
    expect(await countOf('comprehensive', range.from)).toBe(1);
    expect(await auditOf('statements.marked_final', { targetId: `comprehensive:${range.from}..${range.to}` })).toHaveLength(1);
  });

  it('different statements or different ranges at the same moment do not wait for each other: all of them are stored', async () => {
    const answers = await Promise.all([
      markFinal(DIRECTOR, 'income', { from: '2026-09-06', to: TO }),
      markFinal(DIRECTOR, 'income', { from: '2026-09-07', to: TO }),
      markFinal(DIRECTOR, 'cash-flow', { from: '2026-09-06', to: TO }),
    ]);
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    expect(await countOf('income', '2026-09-06')).toBe(1);
    expect(await countOf('income', '2026-09-07')).toBe(1);
    expect(await countOf('cash-flow', '2026-09-06')).toBe(1);
  });
});

// ------------------------------------------------------------------------------------------------------------------ a reopen stamped before the mark

describe('a final marked while a reopen was waiting for its lock does not survive the reopen (event times are the START of a transaction)', () => {
  const range = { from: '2026-09-05', to: TO };
  const readRange = async (type: string) => {
    const res = await t.as(DIRECTOR).get(`${API}/statements/${type}?from=${range.from}&to=${range.to}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as FinancialStatementView;
  };

  it('crafted times: the reopen event is EARLIER than the mark, the second close is LATER; the final is out of date as soon as the month is open, and stays so after the second close', async () => {
    await reopen('2026-10', 'Test: the race of a reopen and a mark');
    await closeMonth(t, '2026-10');
    const events = await prisma.financePeriodEvent.findMany({ where: { month: '2026-10' }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const reopened = events.filter((e) => e.action === 'reopened').at(-1)!;
    const closed = events.filter((e) => e.action === 'close_approved').at(-1)!;
    expect(closed.createdAt.getTime() - reopened.createdAt.getTime()).toBeGreaterThan(2);
    // A mark that began after the reopen began (so it is stamped LATER than the reopen event) but took its lock before the reopen could
    // change the month: its marked_at lies between the reopen event and the second close.
    const markedAt = new Date(Math.floor((reopened.createdAt.getTime() + closed.createdAt.getTime()) / 2));
    expect(markedAt.getTime()).toBeGreaterThan(reopened.createdAt.getTime());
    expect(markedAt.getTime()).toBeLessThan(closed.createdAt.getTime());
    const content = contentOf(await t.app.get(StatementsService).compute(t.app.get(PrismaService), range.from, range.to), 'comprehensive');
    await prisma.statementFinal.create({
      data: {
        statementType: 'comprehensive',
        fromDate: dbDate(range.from),
        toDate: dbDate(range.to),
        financeYearStartMonth: content.financeYearStartMonth,
        content: JSON.parse(JSON.stringify({ sections: content.sections, checks: content.checks })),
        contentSha256: contentHash(content),
        markedBy: directorId,
        markedAt,
      },
    });
    // "no reopen event LATER than the mark" alone would call this final valid (the reopen event is earlier). It is not: the month was
    // closed again after the mark, so the books may have changed under it.
    const v = await readRange('comprehensive');
    expect(v.status).toBe('draft');
    expect(v.finalBy).toBeUndefined();
    expect(v.integrity).toBeUndefined();
    expect(v.notice).toMatch(/^This range was marked final on .*, but October 2026 was reopened around that time\. These figures are live until every month is closed again and the statement is marked final again\.$/);
  });

  it('a new mark is allowed (not already_final) and it stands: the statement is final again, by the new row', async () => {
    const before = await prisma.statementFinal.count({ where: { statementType: 'comprehensive', fromDate: dbDate(range.from), toDate: dbDate(range.to) } });
    expect(before).toBe(1);
    const r = await markFinal(DIRECTOR, 'comprehensive', range);
    expect([r.status, r.body.code], JSON.stringify(r.body)).toEqual([200, undefined]);
    const v = await readRange('comprehensive');
    expect(v).toMatchObject({ status: 'final', finalBy: DIRECTOR });
    expect(v.integrity).toMatchObject({ verified: true, liveMatches: true });
    expect(await prisma.statementFinal.count({ where: { statementType: 'comprehensive', fromDate: dbDate(range.from), toDate: dbDate(range.to) } })).toBe(2);
    expect((await markFinal(DIRECTOR, 'comprehensive', range)).body.code).toBe('already_final');
  });

  it('the same crafted final while the month is still open: draft, and mark-final answers period_not_closed', async () => {
    await reopen('2026-10', 'Test: a reopen after the new mark');
    const v = await readRange('comprehensive');
    expect([v.status, v.notice]).toEqual(['draft', expect.stringMatching(/was reopened on /)]);
    expect((await markFinal(DIRECTOR, 'comprehensive', range)).body).toMatchObject({ code: 'period_not_closed', months: ['2026-10'] });
  });
});
