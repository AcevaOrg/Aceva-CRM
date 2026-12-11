import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FINANCIAL_STATEMENT_TYPES, outboxEventSchema, type FinancialStatementView } from '@aceva/contracts';
import { ENV } from '../src/config/config.module';
import type { Env } from '../src/config/env';
import { lastDayOfMonth } from '../src/common/pakistan-time';
import { OutboxDispatcher } from '../src/events/outbox-dispatcher.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { JobRunner } from '../src/jobs/job-runner.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { GOLDEN_JULY, type ExpectedSet } from '../src/statements/rules/golden-fixtures';
import { contentOf } from '../src/statements/rules/statement-compute';
import { contentHash } from '../src/statements/rules/statement-hash';
import { SNAPSHOT_BACKFILL_JOB, SNAPSHOT_CONSUMER, snapshotBackfillKey } from '../src/statements/rules/statement-snapshot-rules';
import { StatementSnapshotBackfill } from '../src/statements/statement-snapshot.backfill';
import { StatementSnapshotConsumer } from '../src/statements/statement-snapshot.consumer';
import { StatementSnapshotService } from '../src/statements/statement-snapshot.service';
import { StatementsModule } from '../src/statements/statements.module';
import { StatementsService } from '../src/statements/statements.service';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER, approveEntry, closeMonth, postEntry } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { loadGolden } from './m10-support';

/**
 * Module 10, task A3d: the month-close snapshot, through the real application (design 3.3, 3.5, 4.14, 6.2 to 6.4; RECONCILIATION A.13
 * to A.15). When a month is closed (Finance runs the close, the Director approves it) the outbox consumer `statements.snapshot` stores
 * the five statements of that whole month, in PKR, once per close. The dispatcher is not started here (no timers): `dispatcher.tick()`
 * is the consumer's turn, `jobs.tick()` the repair job's. The books are the golden entries of design 4.19. The story:
 *
 *   1. July is closed; until the consumer runs the figures are live with a notice; then exactly five rows (version 1), equal to the live
 *      July statements to the paisa and to the golden figures, the hash verifies, one audit row with no figure; ticking again writes nothing;
 *   2. July is reopened, a posting to an account with no statement role is made and July is closed again: version 2 is stored with a
 *      failing check (stored, shown red, audited `allChecksPass: false`), version 1 is kept untouched and superseded;
 *   3. August is closed, reopened and closed again before any event is delivered: the late first event stores version 2 once;
 *   4. September: an event for a month that is open again is ignored; two servers at once and an unknown approver do not crash;
 *   5. October is closed while nobody delivers events: the repair job (backfill) stores the snapshot, and does nothing when it exists.
 * Every date goes in the request, so nothing depends on the day the test runs.
 */
const STATEMENTS = ['balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive'] as const;
type StatementName = (typeof STATEMENTS)[number];
const FIVE = [...FINANCIAL_STATEMENT_TYPES];
const CTO = 'ACV-0004';
const UNKNOWN = 'ACV-9999';
const JULY = '2026-07';
const AUGUST = '2026-08';
const SEPTEMBER = '2026-09';
const OCTOBER = '2026-10';
const NOT_READY = 'The closed-month snapshot is still being prepared';

let t: TestApp;
let prisma: PrismaClient;
let dispatcher: OutboxDispatcher;
let jobs: JobRunner;
let svc: StatementsService;
let snapshots: StatementSnapshotService;
let consumer: StatementSnapshotConsumer;
let backfill: StatementSnapshotBackfill;
let directorId = '';

type Section = FinancialStatementView['sections'][number];
type Stored = { sections: Section[]; checks: FinancialStatementView['checks'] };

const first = (month: string) => `${month}-01`;
const read = async (type: string, month: string, extra = '', who = DIRECTOR): Promise<FinancialStatementView> => {
  const res = await t.as(who).get(`${API}/statements/${type}?from=${first(month)}&to=${lastDayOfMonth(month)}${extra}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as FinancialStatementView;
};
const versions = async (month: string, who = DIRECTOR) => (await t.as(who).get(`${API}/statements/snapshots/${month}`).expect(200)).body as { month: string; versions: Array<Record<string, unknown>> };
const rowsOf = (month: string, version?: number) =>
  prisma.statementSnapshot.findMany({ where: { month, ...(version === undefined ? {} : { version }) }, orderBy: [{ version: 'asc' }, { statementType: 'asc' }] });
const auditOf = (action: string, month?: string) =>
  prisma.auditLog
    .findMany({ where: { action }, orderBy: { occurredAt: 'asc' }, select: { actorId: true, action: true, targetType: true, targetId: true, outcome: true, reason: true, details: true } })
    .then((rows) => (month === undefined ? rows : rows.filter((r) => (r.details as { month?: string } | null)?.month === month)));
const closedEvents = async (month: string) =>
  (await prisma.outboxEvent.findMany({ where: { type: 'finance.period.closed' }, orderBy: { occurredAt: 'asc' } })).filter((e) => (e.payload as { month: string }).month === month);
const deliveries = () => prisma.outboxDelivery.findMany({ where: { consumer: SNAPSHOT_CONSUMER } });
const reopen = async (month: string, reason: string) => {
  await t.stepUp(DIRECTOR);
  await t.as(DIRECTOR).post(`${API}/periods/${month}/reopen`).send({ reason }).expect(200);
};
const stored = (row: { content: unknown }) => row.content as Stored;
const byType = <T extends { statementType: string }>(rows: T[]): Record<StatementName, T> => Object.fromEntries(rows.map((r) => [r.statementType, r])) as Record<StatementName, T>;

/** Month-end USD rate, then the revaluation entry the close checklist asks for, approved by the Director. */
async function revalue(month: string, rate: string): Promise<void> {
  const saved = await t.as(FINANCE).post(`${API}/exchange-rates`).send({ date: lastDayOfMonth(month), rate });
  expect([201, 409]).toContain(saved.status);
  const made = await t.as(FINANCE).post(`${API}/periods/${month}/revalue`).send({});
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  await approveEntry(t, (made.body as { id: string }).id);
}

// ---------------------------------------------------------------------------------------------------------------- readers of stored content

const pairsOf = (s: Stored, title: string): Array<[string, string]> => {
  const found = s.sections.find((x) => x.title === title);
  if (!found) throw new Error(`No section "${title}" (have ${s.sections.map((x) => x.title).join(' | ')})`);
  return found.lines.map((l) => [l.label, l.amount]);
};
const accountLinesOf = (s: Stored, title: string): Array<[string, string]> =>
  (s.sections.find((x) => x.title === title)?.lines ?? []).filter((l) => l.key.startsWith('acc:')).map((l) => [l.code!, l.amount]);
const amountOf = (s: Stored, key: string, fallback = '0.00') => s.sections.flatMap((x) => x.lines).find((l) => l.key === key)?.amount ?? fallback;

/** The five stored statements against the hand-worked July of design 4.19 (`GOLDEN_JULY`), to the paisa: lines, totals and each statement's own check. */
function expectGoldenJuly(rows: Record<StatementName, Stored>, g: ExpectedSet = GOLDEN_JULY): void {
  const bs = rows['balance-sheet'];
  expect(bs.sections.map((s) => s.title)).toEqual(['Assets', 'Liabilities', 'Equity']);
  expect(pairsOf(bs, 'Assets')).toEqual(g.balanceSheet.assets);
  expect(pairsOf(bs, 'Liabilities')).toEqual(g.balanceSheet.liabilities);
  expect(pairsOf(bs, 'Equity')).toEqual(g.balanceSheet.equity);
  const inc = rows.income;
  expect(pairsOf(inc, 'Revenue')).toEqual(g.income.revenue);
  expect(pairsOf(inc, 'Operating expenses')).toEqual(g.income.operatingExpenses);
  expect(pairsOf(inc, 'Other income and costs')).toEqual(g.income.other);
  const cf = rows['cash-flow'];
  const c = g.cashFlow;
  expect(amountOf(cf, 'cf:profit')).toBe(c.operating.profit);
  expect(amountOf(cf, 'cf:dep')).toBe(c.operating.depreciation);
  expect(amountOf(cf, 'cf:fx-adj')).toBe(c.operating.fxAdjustment);
  expect(accountLinesOf(cf, 'Operating activities')).toEqual(c.operating.workingCapital);
  expect(amountOf(cf, 'sub:operating')).toBe(c.operating.net);
  expect(accountLinesOf(cf, 'Investing activities')).toEqual(c.investing.lines);
  expect(amountOf(cf, 'sub:investing')).toBe(c.investing.net);
  expect(accountLinesOf(cf, 'Financing activities')).toEqual(c.financing.lines);
  expect(amountOf(cf, 'sub:financing')).toBe(c.financing.net);
  expect(amountOf(cf, 'cf:fx')).toBe(c.fxEffect);
  expect(amountOf(cf, 'cf:change')).toBe(c.netChange);
  expect(amountOf(cf, 'cf:open')).toBe(c.start);
  expect(amountOf(cf, 'cf:close')).toBe(c.end);
  const eq = rows.equity;
  expect(amountOf(eq, 'eq:open')).toBe(g.equity.start);
  expect(amountOf(eq, 'eq:profit')).toBe(g.equity.profit);
  expect(amountOf(eq, 'eq:tci')).toBe(g.equity.totalComprehensiveIncome);
  expect(amountOf(eq, 'eq:shares')).toBe(g.equity.sharesIssued);
  expect(amountOf(eq, 'eq:div')).toBe(g.equity.dividends);
  expect(amountOf(eq, 'eq:close')).toBe(g.equity.end);
  const ci = rows.comprehensive;
  expect(pairsOf(ci, 'Profit or loss')).toEqual(g.comprehensive.profitOrLoss);
  expect(pairsOf(ci, 'Other comprehensive income')).toEqual(g.comprehensive.oci);
  STATEMENTS.forEach((type, i) => expect([type, rows[type].checks]).toEqual([type, [g.checks[i]]]));
}

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
  dispatcher = t.app.get(OutboxDispatcher);
  jobs = t.app.get(JobRunner);
  svc = t.app.get(StatementsService);
  snapshots = t.app.get(StatementSnapshotService);
  consumer = t.app.get(StatementSnapshotConsumer);
  backfill = t.app.get(StatementSnapshotBackfill);
  directorId = (await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } })).id;
  await loadGolden(t);
}, 300000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ------------------------------------------------------------------------------------------------------------------ 1. July, version 1

describe('July is closed and the consumer has not run yet', () => {
  it('the names are fixed: one consumer `statements.snapshot` and one job `statements.snapshot_backfill` on the shared runners', () => {
    expect(SNAPSHOT_CONSUMER).toBe('statements.snapshot');
    expect(SNAPSHOT_BACKFILL_JOB).toBe('statements.snapshot_backfill');
    expect(consumer).toBeInstanceOf(StatementSnapshotConsumer);
    expect(t.app.get(OutboxDispatcher)).toBe(dispatcher); // never a second dispatcher or a second job runner
    expect(t.app.get(JobRunner)).toBe(jobs);
  });

  it('closing the month writes the event and nothing else: no row, no audit row, the figures are live with the notice', async () => {
    await closeMonth(t, JULY);
    const events = await closedEvents(JULY);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ version: 1, actor: DIRECTOR, payload: { month: JULY, byEmpId: DIRECTOR }, processedAt: null });
    expect(await rowsOf(JULY)).toHaveLength(0);
    expect(await auditOf('statements.snapshot_created')).toHaveLength(0);
    for (const type of FIVE) {
      const v = await read(type, JULY);
      expect([type, v.status, v.notice, v.snapshotVersion]).toEqual([type, 'draft', NOT_READY, undefined]);
    }
  });

  it('there is no repair job either: the timers are off in the tests (OUTBOX_DISPATCH_INTERVAL_MS is 0), so the start-up scheduling did nothing', async () => {
    expect(await prisma.scheduledJob.count({ where: { type: SNAPSHOT_BACKFILL_JOB } })).toBe(0);
    t.app.get(StatementsModule).onApplicationBootstrap();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(await prisma.scheduledJob.count({ where: { type: SNAPSHOT_BACKFILL_JOB } })).toBe(0);
  });
});

describe('the consumer stores the snapshot of July', () => {
  beforeAll(async () => {
    await dispatcher.tick();
  });

  it('writes exactly five rows, all version 1, one per statement, source close, made for the Director, for the whole month', async () => {
    const rows = await rowsOf(JULY);
    expect(rows).toHaveLength(5);
    expect(rows.map((r) => r.statementType).sort()).toEqual([...FIVE].sort());
    for (const row of rows) {
      expect(row).toMatchObject({ month: JULY, version: 1, source: 'close', createdBy: directorId, financeYearStartMonth: 7 });
      expect([row.fromDate.toISOString().slice(0, 10), row.toDate.toISOString().slice(0, 10)]).toEqual(['2026-07-01', '2026-07-31']);
      expect(row.contentSha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('stores the closing USD rate on or before the last day (280.50 of 31 July), so the optional USD view never changes', async () => {
    for (const row of await rowsOf(JULY)) {
      expect([row.usdRate?.toFixed(6), row.usdRateDate?.toISOString().slice(0, 10)]).toEqual(['280.500000', '2026-07-31']);
    }
  });

  it('the stored content equals the golden July (design 4.19) to the paisa, in PKR, with the check each statement carries', async () => {
    const rows = byType(await rowsOf(JULY, 1));
    expectGoldenJuly(Object.fromEntries(STATEMENTS.map((type) => [type, stored(rows[type])])) as Record<StatementName, Stored>);
  });

  it('the stored content equals the live statements of the same month (the same builders), and its SHA-256 verifies', async () => {
    const set = await svc.compute(t.app.get(PrismaService), first(JULY), lastDayOfMonth(JULY));
    for (const row of await rowsOf(JULY, 1)) {
      const type = row.statementType as StatementName;
      const live = contentOf(set, type);
      expect(row.content, type).toEqual(JSON.parse(JSON.stringify({ sections: live.sections, checks: live.checks })));
      expect(row.contentSha256, type).toBe(contentHash(live));
      const s = stored(row);
      expect(contentHash({ type, from: first(JULY), to: lastDayOfMonth(JULY), financeYearStartMonth: 7, sections: s.sections, checks: s.checks }), type).toBe(row.contentSha256);
    }
  });

  it('the event was delivered to the consumer `statements.snapshot` (recorded in outbox_deliveries) and is processed', async () => {
    const [event] = await closedEvents(JULY);
    expect(event.processedAt).not.toBeNull();
    expect((await deliveries()).filter((d) => d.eventId === event.id)).toHaveLength(1);
  });

  it('the read now shows status snapshot, version 1, no notice, and the integrity of the stored hash (live books still match)', async () => {
    for (const type of FIVE) {
      const v = await read(type, JULY);
      expect(v).toMatchObject({ type, status: 'snapshot', snapshotVersion: 1, superseded: false, currency: 'PKR', rate: '1.000000', warnings: [] });
      expect(v.notice).toBeUndefined();
      expect(v.integrity).toEqual({ sha256: expect.stringMatching(/^[0-9a-f]{64}$/), verified: true, liveMatches: true });
    }
  });

  it('GET /statements/snapshots/:month lists version 1: the Director, from the close, current, verified, all five statements', async () => {
    for (const who of [DIRECTOR, FINANCE, OWNER]) {
      const list = await versions(JULY, who);
      expect(list.versions).toEqual([{ version: 1, createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/), byEmpId: DIRECTOR, source: 'close', current: true, supersededAt: null, verified: true, types: FIVE }]);
    }
    expect((await t.as(CTO).get(`${API}/statements/snapshots/${JULY}`)).status).toBe(404);
  });

  it('writes ONE audit row: actor none, target the month and version, { month, version, types, allChecksPass, closedByEmpId } and no figure', async () => {
    const rows = await auditOf('statements.snapshot_created');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      actorId: null,
      action: 'statements.snapshot_created',
      targetType: 'statement_snapshot',
      targetId: `${JULY}:v1`,
      outcome: 'success',
      reason: null,
      details: { month: JULY, version: 1, types: FIVE, allChecksPass: true, closedByEmpId: DIRECTOR },
    });
    const text = JSON.stringify(rows);
    expect(text).not.toMatch(/\d+\.\d{2}/);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    for (const secret of ['2383000', '413000', '1790500', '678000']) expect(text, secret).not.toContain(secret);
  });

  it('a renamed account does not change a stored snapshot: the rows, the hashes and the words are as they were; a live range shows the new name; renaming it back leaves the books as they were', async () => {
    const oldName = 'Bank: PKR current account (development)';
    const newName = 'Operating bank (renamed by the test)';
    const bankId = ((await t.as(FINANCE).get(`${API}/accounts`).expect(200)).body as Array<{ code: string; id: string }>).find((a) => a.code === '1100')!.id;
    const rowsBefore = JSON.stringify(await rowsOf(JULY, 1));
    const labelsOf = (v: FinancialStatementView) => v.sections.flatMap((s) => s.lines.map((l) => l.label));
    const rename = (name: string) => t.as(FINANCE).patch(`${API}/accounts/${bankId}`).send({ name, reason: 'Test: a rename after the close' });
    try {
      expect((await rename(newName)).status).toBe(200);
      // the five stored rows are byte for byte the same (content, hash, time stamps)
      expect(JSON.stringify(await rowsOf(JULY, 1))).toBe(rowsBefore);
      for (const row of await rowsOf(JULY, 1)) {
        expect(JSON.stringify(row.content), row.statementType).not.toContain(newName);
        expect(contentHash({ type: row.statementType as StatementName, from: first(JULY), to: lastDayOfMonth(JULY), financeYearStartMonth: 7, sections: stored(row).sections, checks: stored(row).checks }), row.statementType).toBe(row.contentSha256);
      }
      // what the screen shows for the month is the stored statement: the old name, a verified hash
      const month = await read('balance-sheet', JULY);
      expect([month.status, month.snapshotVersion]).toEqual(['snapshot', 1]);
      expect(labelsOf(month)).toContain(oldName);
      expect(labelsOf(month)).not.toContain(newName);
      expect(month.integrity?.verified).toBe(true);
      // `liveMatches` compares the FIGURES (account ids and amounts, the check amounts), not the names: after a rename no amount moved, so it
      // stays true on all five statements, although the full hash of the live balance sheet is now another one (the name is in it). A real
      // amount change makes it false: see the "version 1 is untouched" test further down (a posting after the first close).
      const set = await svc.compute(t.app.get(PrismaService), first(JULY), lastDayOfMonth(JULY));
      const balanceRow = (await rowsOf(JULY, 1)).find((r) => r.statementType === 'balance-sheet')!;
      expect(contentHash(contentOf(set, 'balance-sheet')), 'the live content differs by the name').not.toBe(balanceRow.contentSha256);
      for (const row of await rowsOf(JULY, 1)) {
        const one = await read(row.statementType, JULY);
        expect(one.integrity, row.statementType).toEqual({ sha256: row.contentSha256, verified: true, liveMatches: true });
      }
      expect(month.integrity?.liveMatches).toBe(true);
      const opened = await t.as(DIRECTOR).get(`${API}/statements/balance-sheet?from=${first(JULY)}&to=${lastDayOfMonth(JULY)}&version=1`).expect(200);
      expect(labelsOf(opened.body as FinancialStatementView)).toContain(oldName);
      expect((await versions(JULY)).versions[0]).toMatchObject({ version: 1, verified: true, current: true });
      // a live range (not one whole month) uses the account as it is called now
      const live = await t.as(DIRECTOR).get(`${API}/statements/balance-sheet?from=${first(JULY)}&to=2026-07-30`).expect(200);
      expect(labelsOf(live.body as FinancialStatementView)).toContain(newName);
      expect(labelsOf(live.body as FinancialStatementView)).not.toContain(oldName);
    } finally {
      expect((await rename(oldName)).status).toBe(200);
    }
    const back = await read('balance-sheet', JULY);
    expect(back.integrity).toEqual({ sha256: expect.stringMatching(/^[0-9a-f]{64}$/), verified: true, liveMatches: true });
    expect(JSON.stringify(await rowsOf(JULY, 1))).toBe(rowsBefore);
  });

  it('delivering again writes nothing: still five rows and one audit row (idempotent)', async () => {
    await dispatcher.tick();
    await dispatcher.tick();
    expect(await rowsOf(JULY)).toHaveLength(5);
    expect(await auditOf('statements.snapshot_created', JULY)).toHaveLength(1);
  });

  it('handling the same event twice by hand is a no-op: the service answers "exists" and nothing is written', async () => {
    const [event] = await closedEvents(JULY);
    const parsed = outboxEventSchema.parse({ id: event.id, type: event.type, version: event.version, occurredAt: event.occurredAt.toISOString(), actor: event.actor, payload: event.payload });
    await consumer.handle(parsed);
    await consumer.handle(parsed);
    expect(await snapshots.ensure(JULY, DIRECTOR, 'close')).toEqual({ outcome: 'exists', version: 1 });
    expect(await rowsOf(JULY)).toHaveLength(5);
    expect(await auditOf('statements.snapshot_created', JULY)).toHaveLength(1);
  });

  it('a month that was never closed has nothing to store: no row, no audit row, no error', async () => {
    expect(await snapshots.ensure('2026-05', DIRECTOR, 'close')).toEqual({ outcome: 'not_closed' });
    expect(await rowsOf('2026-05')).toHaveLength(0);
  });
});

// ------------------------------------------------------------------------------------------------------------------ 2. July again, version 2

describe('July is reopened, an account with no statement role is posted to, and July is closed again', () => {
  let version1: Awaited<ReturnType<typeof rowsOf>> = [];

  it('the reopen keeps version 1: five rows, still verified, superseded; the same request is live with a notice that names version 1', async () => {
    version1 = await rowsOf(JULY, 1);
    await reopen(JULY, 'A July deposit was not booked');
    expect(await rowsOf(JULY)).toHaveLength(5);
    const v = await read('balance-sheet', JULY);
    expect(v.status).toBe('draft');
    expect(v.notice).toMatch(/\(version 1\) is kept for the record; these figures are live until the month is closed again\.$/);
    const [v1] = (await versions(JULY)).versions;
    expect(v1).toMatchObject({ version: 1, current: false, verified: true });
    expect(v1.supersededAt).toEqual(expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
  });

  it('an account with NO role (an asset) takes a deposit of 10,000.00 from the bank in July, and July is closed again', async () => {
    const created = await t.as(FINANCE).post(`${API}/accounts`).send({ code: '1700', name: 'Deposit with no statement role', group: 'asset', currency: 'PKR' });
    expect([created.status, created.body.statementRole], JSON.stringify(created.body)).toEqual([201, null]);
    await postEntry(t, { date: '2026-07-20', memo: 'Deposit paid from the bank', lines: [{ account: '1700', debit: '10000.00' }, { account: '1100', credit: '10000.00' }] });
    await closeMonth(t, JULY);
    expect((await closedEvents(JULY)).map((e) => e.processedAt === null)).toEqual([false, true]); // the second event waits
    const waiting = await read('cash-flow', JULY);
    expect([waiting.status, waiting.notice]).toEqual(['draft', NOT_READY]);
  });

  it('the consumer stores version 2 with the failing check: five rows, and the audit row says allChecksPass false', async () => {
    await dispatcher.tick();
    const rows = await rowsOf(JULY, 2);
    expect(rows).toHaveLength(5);
    for (const row of rows) expect(row).toMatchObject({ month: JULY, version: 2, source: 'close', createdBy: directorId });
    const audit = await auditOf('statements.snapshot_created', JULY);
    expect(audit).toHaveLength(2);
    expect([audit[1].targetId, audit[1].details]).toEqual([`${JULY}:v2`, { month: JULY, version: 2, types: FIVE, allChecksPass: false, closedByEmpId: DIRECTOR }]);
    expect(audit[0].details).toMatchObject({ version: 1, allChecksPass: true });
  });

  it('a failing check does not stop the snapshot: the read shows status snapshot version 2 with the cash-flow check RED (10,000.00 not in the cash flow)', async () => {
    const cash = await read('cash-flow', JULY);
    expect(cash).toMatchObject({ status: 'snapshot', snapshotVersion: 2, superseded: false });
    expect(cash.notice).toBeUndefined();
    expect(cash.checks).toHaveLength(1);
    expect(cash.checks[0]).toMatchObject({ pass: false, left: { amount: '1790500.00' }, right: { amount: '1780500.00' } }); // the cash flow cannot see the unmapped account
    expect(cash.integrity).toMatchObject({ verified: true, liveMatches: true });
    expect(cash.warnings.map((w) => w.code)).toEqual(['unmapped_account']);
    const balance = await read('balance-sheet', JULY);
    expect([balance.status, balance.snapshotVersion, balance.checks.map((c) => c.pass)]).toEqual(['snapshot', 2, [true]]);
  });

  it('version 1 is untouched: the same five rows (content, hash, time), still the golden July; the books moved on but the old snapshot did not', async () => {
    expect(await rowsOf(JULY, 1)).toEqual(version1);
    expectGoldenJuly(Object.fromEntries(STATEMENTS.map((type) => [type, stored(byType(version1)[type])])) as Record<StatementName, Stored>);
    const old = await read('balance-sheet', JULY, '&version=1');
    expect(old).toMatchObject({ status: 'snapshot', snapshotVersion: 1, superseded: true });
    expect(old.integrity).toMatchObject({ verified: true, liveMatches: false }); // the stored hash still verifies; the live books have moved on (the deposit)
    expect(old.sections.flatMap((s) => s.lines).find((l) => l.label === 'Total assets')?.amount).toBe('2383000.00');
  });

  it('GET /statements/snapshots/:month lists both: version 1 superseded and verified, version 2 current and verified, oldest first', async () => {
    const list = (await versions(JULY)).versions;
    expect(list.map((v) => [v.version, v.current, v.supersededAt === null, v.verified, v.source, v.byEmpId])).toEqual([
      [1, false, false, true, 'close', DIRECTOR],
      [2, true, true, true, 'close', DIRECTOR],
    ]);
  });
});

// ------------------------------------------------------------------------------------------------------------------ 3. August, a late first event

describe('August is closed, reopened and closed again before any event is delivered', () => {
  it('both events wait; the month is at its second close', async () => {
    await closeMonth(t, AUGUST);
    await reopen(AUGUST, 'An August entry was forgotten');
    await closeMonth(t, AUGUST);
    const events = await closedEvents(AUGUST);
    expect(events).toHaveLength(2);
    expect(events.every((e) => e.processedAt === null)).toBe(true);
    expect(await rowsOf(AUGUST)).toHaveLength(0);
  });

  it('the first event, handled late, stores version 2 once (the number of closes); the second event finds it', async () => {
    await dispatcher.tick();
    const rows = await rowsOf(AUGUST);
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((r) => r.version))).toEqual(new Set([2]));
    const audit = await auditOf('statements.snapshot_created', AUGUST);
    expect(audit).toHaveLength(1);
    expect(audit[0].details).toMatchObject({ month: AUGUST, version: 2, closedByEmpId: DIRECTOR });
    const events = await closedEvents(AUGUST);
    const done = await deliveries();
    for (const e of events) expect(done.filter((d) => d.eventId === e.id), e.id).toHaveLength(1);
    expect(events.every((e) => e.processedAt !== null)).toBe(true);
  });

  it('the read shows version 2 as the snapshot and the list has version 2 only (no version 1 was ever stored for August)', async () => {
    const v = await read('income', AUGUST);
    expect(v).toMatchObject({ status: 'snapshot', snapshotVersion: 2, superseded: false });
    expect((await versions(AUGUST)).versions.map((x) => [x.version, x.current])).toEqual([[2, true]]);
    await dispatcher.tick();
    expect(await rowsOf(AUGUST)).toHaveLength(5);
  });
});

// ------------------------------------------------------------------------------------------------------------------ 4. September

describe('an event for a month that is open again, an approver nobody knows, and two servers at once', () => {
  it('September is closed and reopened before its event is delivered: the consumer ignores the event, nothing is stored or audited', async () => {
    await revalue(SEPTEMBER, '282.00');
    await closeMonth(t, SEPTEMBER);
    await reopen(SEPTEMBER, 'September was closed by mistake');
    const [event] = await closedEvents(SEPTEMBER);
    expect(event.processedAt).toBeNull();
    await dispatcher.tick();
    expect(await rowsOf(SEPTEMBER)).toHaveLength(0);
    expect(await auditOf('statements.snapshot_created', SEPTEMBER)).toHaveLength(0);
    const handled = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect([handled.processedAt !== null, handled.lastError]).toEqual([true, null]); // handled, not failed: the next close takes its own snapshot
    expect((await deliveries()).filter((d) => d.eventId === event.id)).toHaveLength(1);
    const v = await read('balance-sheet', SEPTEMBER);
    expect([v.status, v.snapshotVersion, v.notice]).toEqual(['draft', undefined, undefined]);
  });

  it('closed again, two servers handle an event whose approver is not an employee at the same moment: no crash, one set of rows, one audit row, no creator', async () => {
    await closeMonth(t, SEPTEMBER);
    const event = outboxEventSchema.parse({
      id: '5b0f6c1e-2f0b-4d0e-8f1a-0a1b2c3d4e5f',
      type: 'finance.period.closed',
      version: 1,
      occurredAt: new Date().toISOString(),
      actor: UNKNOWN,
      payload: { month: SEPTEMBER, byEmpId: UNKNOWN },
    });
    const answers = await Promise.all([snapshots.ensure(SEPTEMBER, UNKNOWN, 'close'), snapshots.ensure(SEPTEMBER, UNKNOWN, 'close')]);
    expect(answers.filter((a) => a.outcome === 'created')).toEqual([{ outcome: 'created', version: 2 }]); // exactly one of the two stored it
    expect(answers.filter((a) => a.outcome === 'exists')).toEqual([{ outcome: 'exists', version: 2 }]); // the other found it (or lost the race to the unique key)
    await Promise.all([consumer.handle(event), consumer.handle(event)]); // and the event itself, twice at once, changes nothing
    const rows = await rowsOf(SEPTEMBER);
    expect(rows).toHaveLength(5);
    for (const row of rows) expect(row).toMatchObject({ version: 2, source: 'close', createdBy: null }); // two closes so far: version 2
    const audit = await auditOf('statements.snapshot_created', SEPTEMBER);
    expect(audit).toHaveLength(1);
    expect(audit[0].details).toEqual({ month: SEPTEMBER, version: 2, types: FIVE, allChecksPass: expect.any(Boolean), closedByEmpId: null });
    expect((await versions(SEPTEMBER)).versions).toEqual([expect.objectContaining({ version: 2, byEmpId: null, current: true, verified: true })]);
  });

  it('the real event (the Director) and an outbox event for an unknown id are both delivered afterwards without error and write nothing more', async () => {
    await dispatcher.tick();
    const real = (await closedEvents(SEPTEMBER)).at(-1)!;
    expect(real.processedAt).not.toBeNull();
    const unknown = await prisma.outboxEvent.create({
      data: { type: 'finance.period.closed', version: 1, actor: UNKNOWN, payload: { month: JULY, byEmpId: UNKNOWN }, occurredAt: new Date() },
    });
    await dispatcher.tick();
    const handled = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: unknown.id } });
    expect([handled.processedAt !== null, handled.lastError]).toEqual([true, null]);
    expect(await rowsOf(SEPTEMBER)).toHaveLength(5);
    expect(await rowsOf(JULY)).toHaveLength(10);
    expect(await auditOf('statements.snapshot_created', SEPTEMBER)).toHaveLength(1);
  });
});

// ------------------------------------------------------------------------------------------------------------------ 5. October, the backfill

describe('the backfill: a closed month whose event was never delivered', () => {
  it('October is closed while nobody delivers events: no snapshot, and the month is listed as missing', async () => {
    await revalue(OCTOBER, '283.00');
    await closeMonth(t, OCTOBER);
    expect(await rowsOf(OCTOBER)).toHaveLength(0);
    expect(await snapshots.monthsMissingSnapshot()).toEqual([OCTOBER]);
  });

  it('start-up scheduling is armed only when background work is on: one job for October, due now, made by nobody, never made twice', async () => {
    const env = t.app.get<Env>(ENV);
    const armed = new StatementsModule(backfill, { ...env, OUTBOX_DISPATCH_INTERVAL_MS: 5000 });
    armed.onApplicationBootstrap();
    for (let i = 0; i < 50 && (await prisma.scheduledJob.count({ where: { type: SNAPSHOT_BACKFILL_JOB } })) === 0; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    const [job] = await prisma.scheduledJob.findMany({ where: { type: SNAPSHOT_BACKFILL_JOB } });
    expect(job).toMatchObject({ dedupeKey: snapshotBackfillKey(OCTOBER, 1), type: SNAPSHOT_BACKFILL_JOB, status: 'pending', payload: { month: OCTOBER }, createdBy: null });
    expect(job.runAt.getTime()).toBeLessThanOrEqual(t.clock.now().getTime());
    expect(await backfill.scheduleMissing()).toEqual([]); // the job exists: nothing is scheduled a second time
    expect(await prisma.scheduledJob.count({ where: { type: SNAPSHOT_BACKFILL_JOB } })).toBe(1);
  });

  it('the job runner runs it: five rows, version 1, source backfill, for the Director who closed the month, and the audit row says backfilled', async () => {
    expect(await jobs.tick()).toBeGreaterThanOrEqual(1);
    const job = await prisma.scheduledJob.findUniqueOrThrow({ where: { dedupeKey: snapshotBackfillKey(OCTOBER, 1) } });
    expect([job.status, job.lastError]).toEqual(['succeeded', null]);
    const rows = await rowsOf(OCTOBER);
    expect(rows).toHaveLength(5);
    for (const row of rows) expect(row).toMatchObject({ month: OCTOBER, version: 1, source: 'backfill', createdBy: directorId });
    const audit = await auditOf('statements.snapshot_backfilled');
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: null, targetType: 'statement_snapshot', targetId: `${OCTOBER}:v1`, details: { month: OCTOBER, version: 1, types: FIVE, closedByEmpId: DIRECTOR } });
    expect(await auditOf('statements.snapshot_created', OCTOBER)).toHaveLength(0);
    const v = await read('balance-sheet', OCTOBER);
    expect(v).toMatchObject({ status: 'snapshot', snapshotVersion: 1 });
    expect(v.integrity).toMatchObject({ verified: true, liveMatches: true });
    expect((await versions(OCTOBER)).versions).toEqual([expect.objectContaining({ version: 1, source: 'backfill', byEmpId: DIRECTOR, current: true, verified: true })]);
  });

  it('the late event arrives afterwards and finds the snapshot: nothing is written twice', async () => {
    await dispatcher.tick();
    expect(await rowsOf(OCTOBER)).toHaveLength(5);
    expect(await auditOf('statements.snapshot_created', OCTOBER)).toHaveLength(0);
    expect(await auditOf('statements.snapshot_backfilled')).toHaveLength(1);
    const [event] = await closedEvents(OCTOBER);
    expect(event.processedAt).not.toBeNull();
  });

  it('the job does nothing when the snapshot exists: a second run, and a job for a month that is not closed, write nothing', async () => {
    expect(await backfill.run(OCTOBER)).toEqual({ outcome: 'exists', version: 1 });
    expect(await backfill.run('2026-11')).toEqual({ outcome: 'not_closed' });
    await jobs.scheduleOnce(SNAPSHOT_BACKFILL_JOB, `${snapshotBackfillKey(OCTOBER, 1)}:again`, t.clock.now(), { month: OCTOBER }, null);
    await jobs.tick();
    const again = await prisma.scheduledJob.findUniqueOrThrow({ where: { dedupeKey: `${snapshotBackfillKey(OCTOBER, 1)}:again` } });
    expect(again.status).toBe('succeeded');
    expect(await rowsOf(OCTOBER)).toHaveLength(5);
    expect(await auditOf('statements.snapshot_backfilled')).toHaveLength(1);
    expect(await snapshots.monthsMissingSnapshot()).toEqual([]);
    expect(await backfill.scheduleMissing()).toEqual([]);
  });

  it('a job that names no month, or a month that is not YYYY-MM, fails (the runner retries it) instead of writing anything', async () => {
    await expect(backfill.run('October')).rejects.toThrow(/does not look like/);
    await expect(snapshots.ensure('2026-13', DIRECTOR, 'backfill')).rejects.toThrow(RangeError);
    expect(await prisma.statementSnapshot.count()).toBe(5 * 5); // July 2, August 1, September 1, October 1 versions
  });
});

// ------------------------------------------------------------------------------------------------------------------ the whole story

describe('what the audit log holds', () => {
  it('every snapshot audit row has the same five keys, no actor, no figure and no internal id', async () => {
    const rows = [...(await auditOf('statements.snapshot_created')), ...(await auditOf('statements.snapshot_backfilled'))];
    expect(rows).toHaveLength(2 + 1 + 1 + 1); // July x2, August, September, October (backfilled)
    for (const row of rows) {
      expect(row.actorId).toBeNull();
      expect(Object.keys(row.details as object).sort()).toEqual(['allChecksPass', 'closedByEmpId', 'month', 'types', 'version']);
    }
    const text = JSON.stringify(rows);
    expect(text).not.toMatch(/\d+\.\d{2}/);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });
});

// ------------------------------------------------------------------------------------------------------------------ 6. a later close of a repaired month

describe('the backfill key holds the close version: a month repaired once is repaired again after a second close whose event is lost', () => {
  it('October is reopened and closed again while nobody delivers events: version 2 is missing, and its own job is scheduled next to the finished job of version 1', async () => {
    await reopen(OCTOBER, 'Test: a second close of a repaired month');
    await closeMonth(t, OCTOBER);
    expect((await closedEvents(OCTOBER)).map((e) => e.processedAt !== null)).toEqual([true, false]); // the first event was delivered, the second waits
    expect(await rowsOf(OCTOBER, 2)).toHaveLength(0);
    expect(await snapshots.monthsMissingSnapshot()).toEqual([OCTOBER]);
    // with a key of the month alone the finished job of version 1 would block this: nothing would ever repair version 2
    expect(await backfill.scheduleMissing()).toEqual([OCTOBER]);
    const jobsOfOctober = await prisma.scheduledJob.findMany({ where: { type: SNAPSHOT_BACKFILL_JOB, dedupeKey: { in: [snapshotBackfillKey(OCTOBER, 1), snapshotBackfillKey(OCTOBER, 2)] } }, orderBy: { dedupeKey: 'asc' } });
    expect(jobsOfOctober.map((j) => [j.dedupeKey, j.status])).toEqual([
      [snapshotBackfillKey(OCTOBER, 1), 'succeeded'],
      [snapshotBackfillKey(OCTOBER, 2), 'pending'],
    ]);
    expect(await backfill.scheduleMissing()).toEqual([]); // the job of this close exists now: nothing is made twice
  });

  it('the job stores version 2 (source backfill, audit target 2026-10:v2); version 1 is untouched; the late event then finds the rows', async () => {
    const version1 = JSON.stringify(await rowsOf(OCTOBER, 1));
    expect(await jobs.tick()).toBeGreaterThanOrEqual(1);
    const rows = await rowsOf(OCTOBER, 2);
    expect(rows).toHaveLength(5);
    for (const row of rows) expect(row).toMatchObject({ month: OCTOBER, version: 2, source: 'backfill', createdBy: directorId });
    expect(JSON.stringify(await rowsOf(OCTOBER, 1))).toBe(version1);
    const audit = await auditOf('statements.snapshot_backfilled');
    expect(audit.map((a) => a.targetId)).toEqual([`${OCTOBER}:v1`, `${OCTOBER}:v2`]);
    await dispatcher.tick();
    expect(await rowsOf(OCTOBER, 2)).toHaveLength(5);
    expect(await auditOf('statements.snapshot_created', OCTOBER)).toHaveLength(0);
    expect((await closedEvents(OCTOBER)).every((e) => e.processedAt !== null)).toBe(true);
    expect(await snapshots.monthsMissingSnapshot()).toEqual([]);
    expect(await backfill.scheduleMissing()).toEqual([]);
    expect(await read('balance-sheet', OCTOBER)).toMatchObject({ status: 'snapshot', snapshotVersion: 2 });
  });
});
