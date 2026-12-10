import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FINANCIAL_STATEMENT_TYPES, type FinancialStatementView } from '@aceva/contracts';
import { dbDate, lastDayOfMonth } from '../src/common/pakistan-time';
import type { PrismaClient } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { GOLDEN_JULY } from '../src/statements/rules/golden-fixtures';
import { contentOf } from '../src/statements/rules/statement-compute';
import { contentHash } from '../src/statements/rules/statement-hash';
import { StatementDataService } from '../src/statements/statement-data.service';
import { StatementsService } from '../src/statements/statements.service';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, OWNER, closeMonth, pair, postEntry } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { loadGolden } from './m10-support';

/**
 * Module 10, task A3b: which version of a statement is shown, through the real endpoints (design 4.13 and 5.3). The golden books of
 * design 4.19 are posted, July is closed by the people (Finance runs it, the Director approves), and then the stored statements are put
 * in the way the snapshot consumer (task A3d) will: five rows per version built by `StatementsService.compute` and `contentOf`, hashed
 * with `contentHash`. The tests follow one story: closed with no snapshot yet, snapshot, reopened (the old one is kept but superseded,
 * the figures are live), the books change, closed again (version 2), a statement marked final for part of the month, and the final
 * made out of date by a reopen. The consumer itself and the mark-final route are tested by their own tasks; here only the READ is.
 */
const CTO = 'ACV-0004';
const MONTH = '2026-07';
const FROM = '2026-07-01';
const TO = '2026-07-31';

let t: TestApp;
let prisma: PrismaClient;
let svc: StatementsService;
let data: StatementDataService;
let directorId = '';

const read = async (type: string, from: string, to: string, extra = '', who = DIRECTOR): Promise<FinancialStatementView> => {
  const res = await t.as(who).get(`${API}/statements/${type}?from=${from}&to=${to}${extra}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as FinancialStatementView;
};
const lines = (v: FinancialStatementView) => v.sections.flatMap((s) => s.lines);
const total = (v: FinancialStatementView, label = 'Total assets') => lines(v).find((l) => l.label === label)?.amount;
const versions = async (who = DIRECTOR) => (await t.as(who).get(`${API}/statements/snapshots/${MONTH}`).expect(200)).body as { month: string; versions: Array<Record<string, unknown>> };

/** Stores the five statements of a whole month as the next snapshot version, the way the consumer will (live figures, hash, stored rate). */
async function storeSnapshots(version: number): Promise<void> {
  const db = t.app.get(PrismaService);
  const to = lastDayOfMonth(MONTH);
  const set = await svc.compute(db, `${MONTH}-01`, to);
  const rate = await data.rateOn(db, to);
  await prisma.statementSnapshot.createMany({
    data: FINANCIAL_STATEMENT_TYPES.map((type) => {
      const content = contentOf(set, type);
      return {
        month: MONTH,
        version,
        statementType: type,
        fromDate: dbDate(content.from),
        toDate: dbDate(content.to),
        financeYearStartMonth: content.financeYearStartMonth,
        usdRate: rate?.rate ?? null,
        usdRateDate: rate ? dbDate(rate.date) : null,
        content: JSON.parse(JSON.stringify({ sections: content.sections, checks: content.checks })),
        contentSha256: contentHash(content),
        source: 'close' as const,
        createdBy: directorId,
      };
    }),
  });
}

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
  svc = t.app.get(StatementsService);
  data = t.app.get(StatementDataService);
  directorId = (await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } })).id;
  await loadGolden(t);
}, 300000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('a month that is open has live figures and no saved versions', () => {
  it('the statements are a draft with no snapshot fields, no notice and no integrity', async () => {
    for (const type of FINANCIAL_STATEMENT_TYPES) {
      const v = await read(type, FROM, TO);
      expect([type, v.status, v.snapshotVersion, v.snapshotAt, v.superseded, v.finalBy, v.finalAt, v.notice, v.integrity]).toEqual([type, 'draft', undefined, undefined, undefined, undefined, undefined, undefined, undefined]);
    }
  });

  it('an open month with no finance period row is unknown to the snapshot list (404)', async () => {
    expect((await t.as(DIRECTOR).get(`${API}/statements/snapshots/${MONTH}`)).status).toBe(404);
  });
});

describe('closed, and the snapshot is not there yet', () => {
  it('July is closed by Finance and approved by the Director; until a snapshot exists the figures are live and a notice says so', async () => {
    await closeMonth(t, MONTH);
    for (const type of FINANCIAL_STATEMENT_TYPES) {
      const v = await read(type, FROM, TO);
      expect([type, v.status, v.notice, v.snapshotVersion]).toEqual([type, 'draft', 'The closed-month snapshot is still being prepared', undefined]);
    }
    expect(total(await read('balance-sheet', FROM, TO))).toBe('2383000.00');
  });

  it('the snapshot list of a known month with no snapshot is empty (the month has a finance period row now)', async () => {
    expect(await versions()).toEqual({ month: MONTH, versions: [] });
  });
});

describe('version 1 is stored', () => {
  beforeAll(async () => {
    await storeSnapshots(1);
  });

  it('a whole closed month is a snapshot: the stored figures, the stored check, no notice, and the integrity of the stored hash', async () => {
    for (const type of FINANCIAL_STATEMENT_TYPES) {
      const v = await read(type, FROM, TO);
      expect(v).toMatchObject({ type, status: 'snapshot', snapshotVersion: 1, superseded: false, currency: 'PKR', rate: '1.000000', warnings: [] });
      expect(v.snapshotAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(v.notice).toBeUndefined();
      expect(v.integrity).toEqual({ sha256: expect.stringMatching(/^[0-9a-f]{64}$/), verified: true, liveMatches: true });
      expect(v.finalBy).toBeUndefined();
    }
    const bs = await read('balance-sheet', FROM, TO);
    expect(total(bs)).toBe(GOLDEN_JULY.balanceSheet.totals.assets);
    expect(bs.checks).toEqual([GOLDEN_JULY.checks[0]]);
    expect(await read('cash-flow', FROM, TO).then((v) => v.checks)).toEqual([GOLDEN_JULY.checks[2]]);
  });

  it('the snapshot is the same figures as the live statement of the same window (a range that is not one whole month is live)', async () => {
    const snapshot = await read('income', FROM, TO);
    const part = await read('income', FROM, '2026-07-30');
    expect(part.status).toBe('draft');
    expect(lines(snapshot).find((l) => l.label === 'Net profit for the period')?.amount).toBe('413000.00');
    expect(lines(part).find((l) => l.label === 'Net profit for the period')?.amount).toBe('418000.00'); // 413,000.00 without the depreciation (7,500.00) and the exchange gain (2,500.00) of 31 July
    const julAug = await read('income', FROM, '2026-08-31');
    expect(julAug.status).toBe('draft'); // August is open
  });

  it('USD uses the rate stored with the snapshot (280.50 of 31 July); compare puts the live previous month beside it', async () => {
    const usd = await read('balance-sheet', FROM, TO, '&currency=USD');
    expect(usd).toMatchObject({ status: 'snapshot', currency: 'USD', rate: '280.500000', rateDate: '2026-07-31' });
    expect(total(usd)).toBe('8495.54'); // 2,383,000.00 / 280.50
    const compared = await read('balance-sheet', FROM, TO, '&compare=true');
    expect(compared).toMatchObject({ status: 'snapshot', compare: { from: '2026-06-01', to: '2026-06-30' } });
    const line = lines(compared).find((l) => l.label === 'Total assets');
    expect([line?.amount, line?.compareAmount]).toEqual(['2383000.00', '1400000.00']);
  });

  it('GET /statements/snapshots/:month: version 1, the Director who approved it, current, verified, all five statements', async () => {
    const list = await versions();
    expect(list.versions).toHaveLength(1);
    expect(list.versions[0]).toEqual({
      version: 1,
      createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      byEmpId: DIRECTOR,
      source: 'close',
      current: true,
      supersededAt: null,
      verified: true,
      types: [...FINANCIAL_STATEMENT_TYPES],
    });
    expect(JSON.stringify(list)).not.toContain(directorId); // an Emp-ID, never the internal id
    for (const who of [FINANCE, OWNER]) expect((await versions(who)).versions).toHaveLength(1);
    expect((await t.as(CTO).get(`${API}/statements/snapshots/${MONTH}`)).status).toBe(404);
  });

  it('version=1 opens the same stored statement; a version that is not there is 404', async () => {
    const v1 = await read('balance-sheet', FROM, TO, '&version=1');
    expect(v1).toMatchObject({ status: 'snapshot', snapshotVersion: 1, superseded: false });
    expect(v1.notice).toBeUndefined();
    expect((await t.as(DIRECTOR).get(`${API}/statements/balance-sheet?from=${FROM}&to=${TO}&version=2`)).status).toBe(404);
  });
});

describe('the month is reopened: the old snapshot is kept for the record, the figures are live', () => {
  it('the Director reopens July with a reason and confirm again; the same request now answers live with a notice that names the version', async () => {
    await t.stepUp(DIRECTOR);
    await t.as(DIRECTOR).post(`${API}/periods/${MONTH}/reopen`).send({ reason: 'A July supplier cost is missing' }).expect(200);
    const v = await read('balance-sheet', FROM, TO);
    expect(v.status).toBe('draft');
    expect(v.snapshotVersion).toBeUndefined();
    expect(v.notice).toMatch(/^July 2026 was reopened on \d{1,2} [A-Z][a-z]{2} \d{4}\. The snapshot of \d{1,2} [A-Z][a-z]{2} \d{4} \(version 1\) is kept for the record; these figures are live until the month is closed again\.$/);
    expect(v.integrity).toBeUndefined();
  });

  it('the list shows version 1 as no longer current, with the time of the reopen', async () => {
    const [v1] = (await versions()).versions;
    expect(v1).toMatchObject({ version: 1, current: false, verified: true });
    expect(v1.supersededAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('version=1 still opens the stored statement, marked superseded, with its own notice', async () => {
    const v1 = await read('balance-sheet', FROM, TO, '&version=1');
    expect(v1).toMatchObject({ status: 'snapshot', snapshotVersion: 1, superseded: true });
    expect(v1.notice).toMatch(/^This is version 1 of July 2026, taken on .* The month was reopened on .*, so it is kept for the record only\.$/);
    expect(v1.integrity).toMatchObject({ verified: true, liveMatches: true });
  });

  it('when the books change after the reopen, the stored version keeps its figures and its integrity says the live books no longer match', async () => {
    await postEntry(t, { date: '2026-07-29', memo: 'A missing July cost', lines: pair('1000.00') }); // Dr 5200 office expenses / Cr 1100 bank
    const stored = await read('balance-sheet', FROM, TO, '&version=1');
    expect(total(stored)).toBe('2383000.00');
    expect(stored.integrity).toMatchObject({ verified: true, liveMatches: false });
    const live = await read('balance-sheet', FROM, TO);
    expect([live.status, total(live)]).toEqual(['draft', '2382000.00']);
    expect(lines(await read('income', FROM, TO)).find((l) => l.label === 'Net profit for the period')?.amount).toBe('412000.00');
  });
});

describe('closed again: version 2', () => {
  it('until its snapshot is stored the month shows live figures with the notice; then version 2 is the snapshot and version 1 is kept', async () => {
    await closeMonth(t, MONTH);
    const waiting = await read('balance-sheet', FROM, TO);
    expect([waiting.status, waiting.notice]).toEqual(['draft', 'The closed-month snapshot is still being prepared']);
    await storeSnapshots(2);
    const v2 = await read('balance-sheet', FROM, TO);
    expect(v2).toMatchObject({ status: 'snapshot', snapshotVersion: 2, superseded: false });
    expect(v2.notice).toBeUndefined();
    expect(total(v2)).toBe('2382000.00');
    expect(v2.integrity).toMatchObject({ verified: true, liveMatches: true });
    const v1 = await read('balance-sheet', FROM, TO, '&version=1');
    expect(v1).toMatchObject({ snapshotVersion: 1, superseded: true });
    expect(v1.notice).toMatch(/was reopened/); // v1 was replaced by a reopen and a later close
    expect(total(v1)).toBe('2383000.00');
  });

  it('the list: version 1 superseded (verified), version 2 current (verified), oldest first', async () => {
    const list = (await versions()).versions;
    expect(list.map((v) => [v.version, v.current, v.supersededAt === null, v.verified])).toEqual([
      [1, false, false, true],
      [2, true, true, true],
    ]);
  });
});

describe('a statement marked final for part of the month', () => {
  const FINAL_TO = '2026-07-15';

  it('a final for 1 to 15 July (every month it touches is closed) is shown as final: who, when, the stored figures and their integrity', async () => {
    const db = t.app.get(PrismaService);
    const set = await svc.compute(db, FROM, FINAL_TO);
    const content = contentOf(set, 'income');
    await prisma.statementFinal.create({
      data: {
        statementType: 'income',
        fromDate: dbDate(FROM),
        toDate: dbDate(FINAL_TO),
        financeYearStartMonth: content.financeYearStartMonth,
        usdRate: '280.500000',
        usdRateDate: dbDate('2026-07-31'),
        content: JSON.parse(JSON.stringify({ sections: content.sections, checks: content.checks })),
        contentSha256: contentHash(content),
        markedBy: directorId,
      },
    });
    const v = await read('income', FROM, FINAL_TO);
    expect(v).toMatchObject({ status: 'final', finalBy: DIRECTOR, currency: 'PKR', warnings: [] });
    expect(v.finalAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(v.integrity).toEqual({ sha256: expect.stringMatching(/^[0-9a-f]{64}$/), verified: true, liveMatches: true });
    expect(v.snapshotVersion).toBeUndefined();
    expect(v.checks.every((c) => c.pass)).toBe(true);
    // The other statements of the same range were not marked final: they are live.
    expect((await read('balance-sheet', FROM, FINAL_TO)).status).toBe('draft');
  });

  it('USD of a final uses the rate stored with it, even though no rate is saved on or before 15 July', async () => {
    const usd = await read('income', FROM, FINAL_TO, '&currency=USD');
    expect(usd).toMatchObject({ status: 'final', currency: 'USD', rate: '280.500000', rateDate: '2026-07-31' });
    const live = await t.as(DIRECTOR).get(`${API}/statements/balance-sheet?from=${FROM}&to=${FINAL_TO}&currency=USD`);
    expect([live.status, live.body.code]).toEqual([400, 'rate_missing']); // live figures need a saved rate on or before the day
  });

  it('a reopen after the mark makes the final out of date: the range answers live and the notice says why', async () => {
    await t.stepUp(DIRECTOR);
    await t.as(DIRECTOR).post(`${API}/periods/${MONTH}/reopen`).send({ reason: 'Reopened again to check the final' }).expect(200);
    const v = await read('income', FROM, FINAL_TO);
    expect(v.status).toBe('draft');
    expect(v.finalBy).toBeUndefined();
    expect(v.notice).toMatch(/^This range was marked final on .*, but July 2026 was reopened on .*\. These figures are live until every month is closed again and the statement is marked final again\.$/);
    expect(v.integrity).toBeUndefined();
  });
});
