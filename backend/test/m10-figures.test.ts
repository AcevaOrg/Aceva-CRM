import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FINANCIAL_STATEMENT_TYPES, type FinancialStatementCheckView, type FinancialStatementSectionView, type FinancialStatementType, type FinancialStatementView } from '@aceva/contracts';
import { dec } from '../src/common/money';
import { dbDate, lastDayOfMonth } from '../src/common/pakistan-time';
import { LedgerQueryService } from '../src/finance/ledger-query.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import {
  GOLDEN_F1_TABLE,
  GOLDEN_ACCOUNTS,
  GOLDEN_G6_REVERSAL,
  GOLDEN_JUL_AUG,
  GOLDEN_JULY,
  GOLDEN_OCI_ACCOUNT,
  GOLDEN_OCI_ADDON,
  GOLDEN_OCI_ENTRY,
  GOLDEN_REPORTS,
  GOLDEN_REVERSAL_JULY,
  GOLDEN_UNPOSTED_ENTRY,
  GOLDEN_WINDOWS,
  MARK_FINAL_ENTRIES,
  type GoldenEntry,
} from '../src/statements/rules/golden-fixtures';
import { taxPayableTable } from '../src/statements/rules/report-tables';
import { contentHash, verifySnapshot } from '../src/statements/rules/statement-hash';
import { closeNumber, resolveSource, snapshotVersionState } from '../src/statements/rules/statement-status';
import { windowOf, type AccountMeta, type Window } from '../src/statements/rules/statement-types';
import { latestRateOnOrBefore } from '../src/statements/rules/statement-usd';
import { StatementDataService } from '../src/statements/statement-data.service';
import { createTestApp, type TestApp } from './helpers/app';
import { API, DIRECTOR, FINANCE, makeInvoice } from './helpers/finance-fixtures';
import { createTestPrisma, inRolledBackTransaction } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { accountMetas, asExpectedSet, buildStatements, figureDifferences, figuresByCode, leaveUnposted, loadGolden, postGolden, referenceFigures, type GoldenBooks } from './m10-support';

/**
 * Module 10, task A3a: `StatementDataService`, the grouped SQL behind the statements. The golden entries of design 4.19 are posted
 * through the real API (`m10-support.ts`); then, for every window the golden fixtures define, `figures()` must equal the pure reference
 * `figuresFromLines()` of the same entries, account by account to the paisa, and the figures must give the golden statements through
 * the pure builders. The books grow in stages (base set, unposted entries, the OCI add-on, a reversal, the September and October
 * entries and some extra cases), and every stage is compared again; the golden statement numbers are asserted at the stage where
 * the books are exactly the set the design describes. Every date is passed to the API, so nothing depends on the day the test runs.
 */
const W = GOLDEN_WINDOWS;
const win = (from: string, to: string, startMonth = 7): Window => windowOf(from, to, startMonth);

/** Every window the golden fixtures define, and a few more that stress the five windows of the SQL. */
const WINDOWS: Array<[string, Window]> = [
  ['1 Jul to 31 Aug (the main window)', W.julAug],
  ['July alone', W.july],
  ['August alone', W.august],
  ['1 May to 30 Jun (the compare window in the old finance year)', W.previousOfJulAug],
  ['September and October (the mark-final window)', W.septOct],
  ['a window before any entry (2025)', win('2025-01-01', '2025-12-31')],
  ['a window after every entry (January 2027)', win('2027-01-01', '2027-01-31')],
  ['one day with a revaluation (31 Jul)', win('2026-07-31', '2026-07-31')],
  ['one day with the August revaluation (31 Aug)', win('2026-08-31', '2026-08-31')],
  ['across a month end (31 Jul to 1 Aug)', win('2026-07-31', '2026-08-01')],
  ['a calendar finance year (start month 1)', { from: '2026-07-01', to: '2026-08-31', fyStart: '2026-01-01', fyStartMonth: 1 }],
  ['a finance year that starts in April', win('2026-07-01', '2026-10-31', 4)],
];

let t: TestApp;
let prisma: PrismaClient;
let db: PrismaService;
let data: StatementDataService;
let books: GoldenBooks;
let directorId = '';

/** Figures as plain `[beforeFrom, inPeriod, uptoTo, beforeFy, fyToDate, fxOnCash]` strings, by account code. */
const rowOf = (f: { beforeFrom: { toFixed: (n: number) => string }; inPeriod: { toFixed: (n: number) => string }; uptoTo: { toFixed: (n: number) => string }; beforeFy: { toFixed: (n: number) => string }; fyToDate: { toFixed: (n: number) => string }; fxOnCash: { toFixed: (n: number) => string } }) =>
  [f.beforeFrom, f.inPeriod, f.uptoTo, f.beforeFy, f.fyToDate, f.fxOnCash].map((d) => d.toFixed(2));

/** The SQL figures of a window equal the pure reference over the entries posted so far. */
async function expectSqlEqualsReference(window: Window): Promise<void> {
  const accounts = await accountMetas(t);
  const sql = await data.figures(db, window);
  const reference = referenceFigures(books.posted, accounts, window);
  expect(figureDifferences(sql, reference, accounts)).toEqual([]);
}

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
  db = t.app.get(PrismaService);
  data = t.app.get(StatementDataService);
  directorId = (await prisma.employee.findUniqueOrThrow({ where: { empId: 'ACV-0003' } })).id;
  books = await loadGolden(t); // G1 to G16 and G18 (17 entries), the accounts 1500, 1590, 3400, 5800, 5860 and the projects P1 and P2
}, 300000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ---------------------------------------------------------------------------------------------------------------------- the chart

describe('accounts()', () => {
  it('the chart as the rules need it: id, code, name, group, role, flags, parent, header, currency (the 17 development accounts and the 5 created ones)', async () => {
    const accounts = await data.accounts(db);
    expect(accounts).toHaveLength(22);
    expect(accounts.map((a) => a.code)).toEqual([...GOLDEN_ACCOUNTS.map((a) => a.code)].sort((a, b) => a.localeCompare(b)));
    for (const golden of GOLDEN_ACCOUNTS) {
      const real = accounts.find((a) => a.code === golden.code);
      expect(real, golden.code).toBeDefined();
      expect({ ...real!, id: '', parentId: null }).toEqual({ ...golden, id: '', parentId: null });
      expect(real!.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      expect(real!.id).toBe(books.ids[golden.code]);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------------- stage A: the base set

describe('figures(): the grouped SQL equals the pure reference on the base set (G1 to G16 and G18)', () => {
  it('17 golden entries are posted', () => {
    expect(books.posted.map((e) => e.id)).toEqual(['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9', 'G10', 'G11', 'G12', 'G13', 'G14', 'G15', 'G16', 'G18']);
  });

  it.each(WINDOWS)('%s', async (_name, window) => {
    await expectSqlEqualsReference(window);
  });

  it('1 Jul to 31 Aug equals the hand table F1 of the design (typed, not computed), account by account, and has a row for no other account', async () => {
    const accounts = await accountMetas(t);
    const sql = figuresByCode(await data.figures(db, W.julAug), accounts);
    for (const [code, row] of Object.entries(GOLDEN_F1_TABLE)) {
      const f = sql.get(code);
      expect(f, `account ${code}`).toBeDefined();
      expect(rowOf(f!), `account ${code}`).toEqual(row.slice(0, 6));
      expect(f!.foreign?.toFixed(2) ?? null, `account ${code} foreign`).toBe(row[6]);
    }
    expect([...sql.keys()].sort()).toEqual(Object.keys(GOLDEN_F1_TABLE).sort());
  });

  it('every window sums to zero in each of the first three figures (a balanced ledger)', async () => {
    for (const [name, window] of WINDOWS) {
      const rows = await data.figures(db, window);
      const total = (key: 'beforeFrom' | 'inPeriod' | 'uptoTo' | 'beforeFy' | 'fyToDate') => rows.reduce((sum, r) => sum.plus(r[key]), dec(0)).toFixed(2);
      expect([total('beforeFrom'), total('inPeriod'), total('uptoTo'), total('beforeFy'), total('fyToDate')], name).toEqual(['0.00', '0.00', '0.00', '0.00', '0.00']);
    }
  });

  it('a window with nothing dated on or before its end has no row at all', async () => {
    expect(await data.figures(db, win('2025-01-01', '2025-12-31'))).toEqual([]);
  });

  it('fxOnCash: only the pure exchange entries count (the two revaluations G12 and G18): 1110 gets 3,000.00 for both months, 2,500.00 for July, 500.00 for August, nothing on 1100', async () => {
    const accounts = await accountMetas(t);
    const fxOn = async (window: Window, code: string) => figuresByCode(await data.figures(db, window), accounts).get(code)?.fxOnCash.toFixed(2);
    expect(await fxOn(W.julAug, '1110')).toBe('3000.00');
    expect(await fxOn(W.july, '1110')).toBe('2500.00');
    expect(await fxOn(W.august, '1110')).toBe('500.00');
    expect(await fxOn(win('2026-07-31', '2026-07-31'), '1110')).toBe('2500.00');
    expect(await fxOn(W.previousOfJulAug, '1110')).toBeUndefined(); // no row: nothing posted on the USD account yet
    expect(await fxOn(W.julAug, '1100')).toBe('0.00');
    // G4 (Dr 1110 / Cr 4100) is income, not an exchange entry: all of its 278,000.00 is in the period figure, none in fxOnCash
    const usd = figuresByCode(await data.figures(db, W.julAug), accounts).get('1110')!;
    expect([usd.inPeriod.toFixed(2), usd.fxOnCash.toFixed(2)]).toEqual(['281000.00', '3000.00']);
  });

  it('foreign: USD 1,000.00 on the USD bank account (the two revaluations are PKR entries and add nothing), null on every PKR account', async () => {
    const accounts = await accountMetas(t);
    const figures = await data.figures(db, W.julAug);
    for (const f of figures) {
      const account = accounts.find((a) => a.id === f.accountId)!;
      if (account.code === '1110') expect(f.foreign?.toFixed(2)).toBe('1000.00');
      else expect(f.foreign, account.code).toBeNull();
    }
    // Module 9's own balance agrees
    const m9 = await t.app.get(LedgerQueryService).balances({ to: '2026-08-31' }, [books.ids['1110']]);
    expect(m9.get(books.ids['1110'])!.foreign.toFixed(2)).toBe('1000.00');
    // before the USD entry of 10 Jul the account has no row, so no USD figure
    const early = figuresByCode(await data.figures(db, win('2026-06-01', '2026-07-09')), accounts);
    expect(early.has('1110')).toBe(false);
  });
});

describe('the whole chain on the base set: SQL figures through the pure builders give the golden statements', () => {
  it('1 Jul to 31 Aug 2026: balance sheet, income statement, comprehensive income, trial balance, cash flow, equity statement and the six checks', async () => {
    const accounts = await accountMetas(t);
    const set = asExpectedSet(buildStatements(accounts, await data.figures(db, W.julAug), W.julAug));
    expect(set.balanceSheet).toEqual(GOLDEN_JUL_AUG.balanceSheet);
    expect(set.income).toEqual(GOLDEN_JUL_AUG.income);
    expect(set.comprehensive).toEqual(GOLDEN_JUL_AUG.comprehensive);
    expect(set.trialBalance).toEqual(GOLDEN_JUL_AUG.trialBalance);
    expect(set.cashFlow).toEqual(GOLDEN_JUL_AUG.cashFlow);
    expect(set.equity).toEqual(GOLDEN_JUL_AUG.equity);
    expect(set.checks).toEqual(GOLDEN_JUL_AUG.checks);
    expect(set.checks.every((c) => c.pass)).toBe(true);
  });

  it('July alone (the month snapshot): the same six statements and checks', async () => {
    const accounts = await accountMetas(t);
    const set = asExpectedSet(buildStatements(accounts, await data.figures(db, W.july), W.july));
    expect(set.balanceSheet).toEqual(GOLDEN_JULY.balanceSheet);
    expect(set.income).toEqual(GOLDEN_JULY.income);
    expect(set.comprehensive).toEqual(GOLDEN_JULY.comprehensive);
    expect(set.trialBalance).toEqual(GOLDEN_JULY.trialBalance);
    expect(set.cashFlow).toEqual(GOLDEN_JULY.cashFlow);
    expect(set.equity).toEqual(GOLDEN_JULY.equity);
    expect(set.checks).toEqual(GOLDEN_JULY.checks);
  });

  it('the compare window (1 May to 30 Jun, the old finance year): all six checks pass, total assets 1,400,000.00', async () => {
    const accounts = await accountMetas(t);
    const set = asExpectedSet(buildStatements(accounts, await data.figures(db, W.previousOfJulAug), W.previousOfJulAug));
    expect(set.balanceSheet.totals.assets).toBe('1400000.00');
    expect(set.checks.every((c) => c.pass)).toBe(true);
  });
});

describe('taxPayable(): the tax payable summary', () => {
  const view = (rows: Awaited<ReturnType<StatementDataService['taxPayable']>>) =>
    rows.map((r) => ({ code: r.code, name: r.name, kind: r.kind, beforeFrom: dec(r.beforeFrom).toFixed(2), debits: dec(r.debits).toFixed(2), credits: dec(r.credits).toFixed(2) }));

  it('1 Jul to 31 Aug: account 2300 opening 0.00, added 10,000.00, paid 0.00, closing 10,000.00 (the golden report)', async () => {
    const rows = await data.taxPayable(db, '2026-07-01', '2026-08-31');
    expect(view(rows)).toEqual([{ code: '2300', name: 'Income tax payable', kind: 'tax_payable', beforeFrom: '0.00', debits: '0.00', credits: '10000.00' }]);
    expect(rows[0].accountId).toBe(books.ids['2300']);
    const g = GOLDEN_REPORTS.taxPayable;
    expect(taxPayableTable(rows).rows[0].cells).toMatchObject({ code: g.code, opening: g.opening, added: g.added, paid: g.paid, closing: g.closing });
  });

  it('August alone: the 10,000.00 is the opening balance, nothing added, nothing paid, closing 10,000.00', async () => {
    const rows = await data.taxPayable(db, '2026-08-01', '2026-08-31');
    expect(view(rows)[0]).toMatchObject({ code: '2300', beforeFrom: '-10000.00', debits: '0.00', credits: '0.00' });
    expect(taxPayableTable(rows).rows[0].cells).toMatchObject({ opening: '10000.00', added: '0.00', paid: '0.00', closing: '10000.00' });
  });

  it('a window before the payroll entry: the active tax account is still listed, with zeros', async () => {
    const rows = await data.taxPayable(db, '2025-01-01', '2025-12-31');
    expect(view(rows)).toEqual([{ code: '2300', name: 'Income tax payable', kind: 'tax_payable', beforeFrom: '0.00', debits: '0.00', credits: '0.00' }]);
  });

  it('only the days from the first to the last day count, both included (the payroll entry of 20 Jul)', async () => {
    expect(view(await data.taxPayable(db, '2026-07-20', '2026-07-20'))[0]).toMatchObject({ credits: '10000.00' });
    expect(view(await data.taxPayable(db, '2026-07-21', '2026-07-31'))[0]).toMatchObject({ beforeFrom: '-10000.00', credits: '0.00' });
    expect(view(await data.taxPayable(db, '2026-07-01', '2026-07-19'))[0]).toMatchObject({ credits: '0.00' });
  });
});

describe('the report feeds delegate to Module 9 (base set)', () => {
  it('trialBalance(asOf): debits and credits both 2,798,500.00 at 31 Aug, 16 accounts', async () => {
    const tb = await data.trialBalance('2026-08-31');
    expect([tb.totalDebit, tb.totalCredit, tb.balanced, tb.rows.length]).toEqual(['2798500.00', '2798500.00', true, 16]);
  });

  it('generalLedger(account, from, to): the PKR bank in July opens with 1,100,000.00 and closes with 1,510,000.00 over 4 lines', async () => {
    const gl = await data.generalLedger(books.ids['1100'], '2026-07-01', '2026-07-31');
    expect([gl.code, gl.opening, gl.closing, gl.lines.length]).toEqual(['1100', '1100000.00', '1510000.00', 4]);
  });

  it('profitByProject: P1 340,000.00, P2 278,000.00, no project (209,500.00); the profits add up to the net profit 408,500.00', async () => {
    const rows = (await data.profitByProject('2026-07-01', '2026-08-31')).rows;
    for (const expected of GOLDEN_REPORTS.profitByProject) {
      const row = rows.find((r) => r.label === expected.project || r.label.startsWith(`${expected.project} `));
      expect(row, expected.project).toBeDefined();
      expect([row!.income, row!.expense, row!.profit].length).toBe(3);
      expect(row!.profit).toBe(expected.profit);
      expect(row!.expense).toBe(expected.costs);
    }
    expect(rows.reduce((sum, r) => sum.plus(r.profit), dec(0)).toFixed(2)).toBe(GOLDEN_REPORTS.profitByProjectTotal);
  });

  it('profitByClient: no line carries a client, so one "No client" row holds the whole net profit 408,500.00', async () => {
    const rows = (await data.profitByClient('2026-07-01', '2026-08-31')).rows;
    expect(rows.map((r) => [r.label, r.profit])).toEqual([['No client', '408500.00']]);
  });

  it('receivablesAging(asOf) and payablesDue(asOf): the golden set has no invoice and no bill', async () => {
    const aging = await data.receivablesAging('2026-08-31');
    expect([aging.date, aging.items.length, aging.total]).toEqual(['2026-08-31', 0, '0.00']);
    const due = await data.payablesDue('2026-08-31');
    expect([due.date, due.items.length, due.total]).toEqual(['2026-08-31', 0, '0.00']);
  });
});

describe('rateOn(): the latest saved USD rate on or before a day (PKR per 1 USD)', () => {
  it('before the first saved rate there is none; on the day and after it the latest earlier or equal rate answers', async () => {
    // loadGolden saved 280.50 for 2026-07-31 and 281.00 for 2026-08-31 (the revaluations G12 and G18)
    expect(await data.rateOn(db, '2025-01-01')).toBeNull();
    expect(await data.rateOn(db, '2026-07-30')).toBeNull();
    expect(await data.rateOn(db, '2026-07-31')).toEqual({ date: '2026-07-31', rate: '280.500000' });
    expect(await data.rateOn(db, '2026-08-15')).toEqual({ date: '2026-07-31', rate: '280.500000' });
    expect(await data.rateOn(db, '2026-08-30')).toEqual({ date: '2026-07-31', rate: '280.500000' });
    expect(await data.rateOn(db, '2026-08-31')).toEqual({ date: '2026-08-31', rate: '281.000000' });
    expect(await data.rateOn(db, '2027-03-01')).toEqual({ date: '2026-08-31', rate: '281.000000' });
  });

  it('gives what the pure helper gives over the saved list (the list Module 9 serves)', async () => {
    const list = await t.as(FINANCE).get(`${API}/exchange-rates`);
    expect(list.status).toBe(200);
    const saved = list.body as Array<{ date: string; rate: string }>;
    expect(saved.map((r) => r.date).sort()).toEqual(['2026-07-31', '2026-08-31']);
    for (const day of ['2026-01-01', '2026-07-30', '2026-07-31', '2026-08-01', '2026-08-31', '2026-12-31']) {
      expect(await data.rateOn(db, day), day).toEqual(latestRateOnOrBefore(saved, day));
    }
  });

  it('refuses a day that is not YYYY-MM-DD', async () => {
    await expect(data.rateOn(db, '31/08/2026')).rejects.toThrow(RangeError);
  });
});

describe('the finance year', () => {
  it('financeYearStartMonth() is the saved setting (7) and window() builds the window of a range from it', async () => {
    expect(await data.financeYearStartMonth(db)).toBe(7);
    expect(await data.window(db, '2026-07-01', '2026-08-31')).toEqual(W.julAug);
    expect(await data.window(db, '2026-05-01', '2026-06-30')).toEqual(W.previousOfJulAug);
  });
});

// ---------------------------------------------------------------------------------------------------------------------- stage B: entries that are not posted

describe('drafts, pending and rejected entries are ignored by the SQL', () => {
  it('a draft, an entry waiting for approval and a rejected entry (Dr 5200 / Cr 1100 9,999.00 on 12 Aug) change no figure in any window', async () => {
    const accounts = await accountMetas(t);
    const before = new Map<string, Awaited<ReturnType<StatementDataService['figures']>>>();
    for (const [name, window] of WINDOWS) before.set(name, await data.figures(db, window));

    await leaveUnposted(t, books, GOLDEN_UNPOSTED_ENTRY, 'draft');
    await leaveUnposted(t, books, GOLDEN_UNPOSTED_ENTRY, 'pending');
    await leaveUnposted(t, books, GOLDEN_UNPOSTED_ENTRY, 'rejected');

    expect(await prisma.journalEntry.count({ where: { status: 'draft' } })).toBe(1);
    expect(await prisma.journalEntry.count({ where: { status: 'pending_approval' } })).toBe(1);
    expect(await prisma.journalEntry.count({ where: { status: 'rejected' } })).toBe(1);
    expect(await prisma.journalLine.count({ where: { entry: { status: { not: 'posted' } } } })).toBe(6);

    for (const [name, window] of WINDOWS) {
      expect(figureDifferences(await data.figures(db, window), before.get(name)!, accounts), name).toEqual([]);
      await expectSqlEqualsReference(window);
    }
    // the day of the three entries: nothing is posted on it, so no account moved (the rows that exist only carry balances forward)
    const thatDay = await data.figures(db, win('2026-08-12', '2026-08-12'));
    expect(thatDay.length).toBeGreaterThan(0);
    expect(thatDay.filter((f) => !f.inPeriod.isZero() || !f.fxOnCash.isZero()).map((f) => books.codes[f.accountId])).toEqual([]);
    // the statements are unchanged: the golden numbers still hold
    const set = asExpectedSet(buildStatements(accounts, await data.figures(db, W.julAug), W.julAug));
    expect(set.balanceSheet.totals.assets).toBe('2468500.00');
    expect(set.income.totals.netProfit).toBe('408500.00');
    expect(set.checks).toEqual(GOLDEN_JUL_AUG.checks);
  });
});

// ---------------------------------------------------------------------------------------------------------------------- stage C: the OCI add-on

describe('the OCI add-on (G17: Dr 1500 / Cr 3500, an equity account with the OCI flag)', () => {
  beforeAll(async () => {
    await postGolden(t, books, [GOLDEN_OCI_ENTRY], [GOLDEN_OCI_ACCOUNT]);
  }, 120000);

  it('accounts() reports 3500 as an equity account with the OCI flag and the role other_equity', async () => {
    const oci = (await data.accounts(db)).find((a) => a.code === '3500');
    expect(oci).toMatchObject({ group: 'equity', role: 'other_equity', isOci: true, isBank: false, currency: 'PKR', isHeader: false });
  });

  it.each(WINDOWS)('%s', async (_name, window) => {
    await expectSqlEqualsReference(window);
  });

  it('1 Jul to 31 Aug: the golden OCI numbers come out of the SQL figures (assets 2,488,500.00, equity 1,978,500.00, comprehensive income 428,500.00, all six checks pass)', async () => {
    const accounts = await accountMetas(t);
    const s = buildStatements(accounts, await data.figures(db, W.julAug), W.julAug);
    const set = asExpectedSet(s);
    const a = GOLDEN_OCI_ADDON;
    expect(set.balanceSheet.totals).toMatchObject({ assets: a.balanceSheet.assets, equity: a.balanceSheet.equity, liabilitiesAndEquity: a.balanceSheet.liabilitiesAndEquity });
    expect(set.balanceSheet.equity).toContainEqual([...a.balanceSheet.ociLine]);
    expect(set.comprehensive.totals).toEqual(a.comprehensive);
    expect(set.equity).toMatchObject({ oci: a.equity.oci, end: a.equity.end });
    expect(set.cashFlow.operating).toMatchObject({ net: a.cashFlow.operating, oci: a.cashFlow.oci });
    expect(set.cashFlow).toMatchObject({ investing: { net: a.cashFlow.investing }, financing: { net: a.cashFlow.financing }, netChange: a.cashFlow.netChange, end: a.cashFlow.end });
    expect(s.checks.every((c) => c.pass)).toBe(a.allChecksPass);
  });

  describe('the same golden OCI numbers through the endpoints (GET /statements/:type and GET /reports/trial-balance, as the Director)', () => {
    const RANGE = 'from=2026-07-01&to=2026-08-31';
    type ViewLine = FinancialStatementView['sections'][number]['lines'][number];
    const view = async (kind: 'statements' | 'reports', type: string): Promise<FinancialStatementView> => {
      const res = await t.as(DIRECTOR).get(`${API}/${kind}/${type}?${RANGE}`);
      expect(res.status, `${type}: ${JSON.stringify(res.body)}`).toBe(200);
      return res.body as FinancialStatementView;
    };
    const linesOf = (v: FinancialStatementView): ViewLine[] => v.sections.flatMap((s) => s.lines);
    const byLabel = (v: FinancialStatementView, label: string): ViewLine | undefined => linesOf(v).find((l) => l.label === label);
    const byKey = (v: FinancialStatementView, key: string): string | undefined => linesOf(v).find((l) => l.key === key)?.amount;
    const pairsOf = (v: FinancialStatementView, title: string): Array<[string, string]> => v.sections.find((s) => s.title === title)!.lines.map((l) => [l.label, l.amount]);
    const accountLines = (v: FinancialStatementView, title: string): Array<[string, string]> => v.sections.find((s) => s.title === title)!.lines.filter((l) => l.key.startsWith('acc:')).map((l) => [l.code!, l.amount]);

    it('balance sheet: assets 2,488,500.00 (fixed assets 470,000.00), the reserve line 20,000.00, equity 1,978,500.00, liabilities unchanged at 510,000.00', async () => {
      const bs = await view('statements', 'balance-sheet');
      const a = GOLDEN_OCI_ADDON.balanceSheet;
      expect(byLabel(bs, 'Total assets')?.amount).toBe(a.assets);
      expect(byLabel(bs, 'Computers and equipment')?.amount).toBe(a.fixedAssets);
      expect(pairsOf(bs, 'Equity')).toContainEqual([...a.ociLine]);
      expect(byLabel(bs, a.ociLine[0])?.accountId).toBe(books.ids['3500']);
      expect(byLabel(bs, 'Total equity')?.amount).toBe(a.equity);
      expect(byLabel(bs, 'Total liabilities and equity')?.amount).toBe(a.liabilitiesAndEquity);
      expect(byLabel(bs, 'Total liabilities')?.amount).toBe('510000.00');
      expect(bs.checks.map((c) => c.pass)).toEqual([true]);
      expect(bs.warnings).toEqual([]);
    });

    it('income statement: other comprehensive income is not profit (net profit stays 408,500.00); comprehensive income: 408,500.00 + 20,000.00 = 428,500.00', async () => {
      const income = await view('statements', 'income');
      expect(byLabel(income, 'Net profit for the period')?.amount).toBe('408500.00');
      const ci = await view('statements', 'comprehensive');
      const a = GOLDEN_OCI_ADDON.comprehensive;
      expect(pairsOf(ci, 'Profit or loss')).toContainEqual(['Net profit for the period', a.netProfit]);
      expect(pairsOf(ci, 'Other comprehensive income')).toEqual([
        ['Items that will not be reclassified to profit or loss', a.oci],
        ['Total comprehensive income', a.totalComprehensiveIncome],
      ]);
      expect(ci.checks.map((c) => c.pass)).toEqual([true]);
    });

    it('changes in equity: OCI 20,000.00 and closing equity 1,978,500.00', async () => {
      const equity = await view('statements', 'equity');
      const a = GOLDEN_OCI_ADDON.equity;
      expect(byKey(equity, 'eq:oci')).toBe(a.oci);
      expect(byKey(equity, 'eq:tci')).toBe(GOLDEN_OCI_ADDON.comprehensive.totalComprehensiveIncome);
      expect(byKey(equity, 'eq:close')).toBe(a.end);
      expect(equity.checks.map((c) => c.pass)).toEqual([true]);
    });

    it('cash flow: the non-cash OCI line 20,000.00, operating 293,000.00, investing (170,000.00), financing 650,000.00, net increase 776,000.00 unchanged, closing cash 1,876,000.00', async () => {
      const cash = await view('statements', 'cash-flow');
      const a = GOLDEN_OCI_ADDON.cashFlow;
      expect(byKey(cash, 'cf:oci')).toBe(a.oci);
      expect(byKey(cash, 'sub:operating')).toBe(a.operating);
      expect(byKey(cash, 'sub:investing')).toBe(a.investing);
      expect(accountLines(cash, 'Investing activities')).toEqual([['1500', a.investing]]); // the equipment line carries the revaluation too
      expect(byKey(cash, 'sub:financing')).toBe(a.financing);
      expect(byKey(cash, 'cf:change')).toBe(a.netChange);
      expect(byKey(cash, 'cf:close')).toBe(a.end);
      expect(cash.checks.map((c) => c.pass)).toEqual([true]);
    });

    it('trial balance: the reserve is a credit of 20,000.00, the equipment a debit of 470,000.00, both totals 2,818,500.00, check 6 passes; every warning list is empty', async () => {
      const trial = await view('reports', 'trial-balance');
      const rows = new Map((trial.table?.rows ?? []).map((r) => [String(r.cells.code), r.cells]));
      expect(rows.get('3500')).toMatchObject({ debit: null, credit: '20000.00' });
      expect(rows.get('1500')).toMatchObject({ debit: '470000.00', credit: null });
      const total = (trial.table?.rows ?? []).find((r) => r.isTotal);
      expect(total?.cells).toMatchObject({ debit: '2818500.00', credit: '2818500.00' });
      expect(trial.checks.map((c) => c.pass)).toEqual([true]);
      for (const type of FINANCIAL_STATEMENT_TYPES) expect([type, (await view('statements', type)).warnings]).toEqual([type, []]);
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------------- stage D: a reversal

describe('a reversal (the reversal of G6 dated 16 Jul, posted through POST /journal-entries/:id/reverse)', () => {
  beforeAll(async () => {
    await postGolden(t, books, [GOLDEN_G6_REVERSAL]);
  }, 120000);

  it('the reversal is a posted entry of its own, linked to the original', async () => {
    const reversal = await prisma.journalEntry.findUniqueOrThrow({ where: { id: books.entries.G6R.id } });
    expect([reversal.status, reversal.source, reversal.reversalOfId]).toEqual(['posted', 'reversal', books.entries.G6.id]);
  });

  it.each([...WINDOWS, ['the day of the reversal (16 Jul)', win('2026-07-16', '2026-07-16')] as [string, Window]])('%s', async (_name, window) => {
    await expectSqlEqualsReference(window);
  });

  it('July alone: the golden reversal numbers come out of the SQL figures (net profit 473,000.00, payables 0.00, liabilities 510,000.00, equity 1,873,000.00, assets 2,383,000.00)', async () => {
    const accounts = await accountMetas(t);
    const s = buildStatements(accounts, await data.figures(db, W.july), W.july);
    const set = asExpectedSet(s);
    const r = GOLDEN_REVERSAL_JULY;
    expect(set.income.totals.netProfit).toBe(r.netProfit);
    expect(set.balanceSheet.liabilities.map(([label]) => label)).not.toContain('Accounts payable'); // zero, so the line is left out
    expect(set.balanceSheet.totals).toMatchObject({ assets: r.assets, liabilities: r.liabilities, equity: r.equity });
    expect(s.checks.every((c) => c.pass)).toBe(true);
  });

  describe('the same golden reversal numbers through the endpoints (July alone, as the Director)', () => {
    const JULY = 'from=2026-07-01&to=2026-07-31';
    type ViewLine = FinancialStatementView['sections'][number]['lines'][number];
    const view = async (kind: 'statements' | 'reports', type: string, extra = ''): Promise<FinancialStatementView> => {
      const res = await t.as(DIRECTOR).get(`${API}/${kind}/${type}?${JULY}${extra}`);
      expect(res.status, `${type}: ${JSON.stringify(res.body)}`).toBe(200);
      return res.body as FinancialStatementView;
    };
    const linesOf = (v: FinancialStatementView): ViewLine[] => v.sections.flatMap((s) => s.lines);
    const byLabel = (v: FinancialStatementView, label: string): ViewLine | undefined => linesOf(v).find((l) => l.label === label);
    const byKey = (v: FinancialStatementView, key: string): string | undefined => linesOf(v).find((l) => l.key === key)?.amount;
    const pairsOf = (v: FinancialStatementView, title: string): Array<[string, string]> => v.sections.find((s) => s.title === title)!.lines.map((l) => [l.label, l.amount]);
    const accountLines = (v: FinancialStatementView, title: string): Array<[string, string]> => v.sections.find((s) => s.title === title)!.lines.filter((l) => l.key.startsWith('acc:')).map((l) => [l.code!, l.amount]);

    it('balance sheet: payables are zero and the line is left out, liabilities 510,000.00, equity 1,873,000.00, assets still 2,383,000.00', async () => {
      const bs = await view('statements', 'balance-sheet');
      const r = GOLDEN_REVERSAL_JULY;
      expect(pairsOf(bs, 'Assets')).toEqual(GOLDEN_JULY.balanceSheet.assets);
      expect(pairsOf(bs, 'Liabilities')).toEqual([
        ['Income tax payable', '10000.00'],
        ['Loans', '500000.00'],
        ['Total liabilities', r.liabilities],
      ]);
      expect(byLabel(bs, 'Accounts payable')).toBeUndefined();
      expect(pairsOf(bs, 'Equity')).toEqual([
        ['Share capital', '1000000.00'],
        ['Retained earnings (incl. prior-year profit)', '400000.00'],
        ['Profit for the current year', r.netProfit],
        ['Total equity', r.equity],
        ['Total liabilities and equity', r.assets],
      ]);
      expect(byLabel(bs, 'Total assets')?.amount).toBe(r.assets);
      expect(bs.checks.map((c) => c.pass)).toEqual([true]);
    });

    it('income statement: the office expenses of G6 are cancelled (the line is gone), operating expenses (207,500.00), net profit 473,000.00', async () => {
      const income = await view('statements', 'income');
      expect(byLabel(income, 'Office expenses')).toBeUndefined();
      expect(pairsOf(income, 'Operating expenses')).toEqual([
        ['Salary expense', '-200000.00'],
        ['Depreciation', '-7500.00'],
        ['Total operating expenses', '-207500.00'],
        ['Operating profit', '470500.00'],
      ]);
      expect(byLabel(income, 'Net profit for the period')?.amount).toBe(GOLDEN_REVERSAL_JULY.netProfit);
      const ci = await view('statements', 'comprehensive');
      expect(pairsOf(ci, 'Profit or loss')).toEqual([
        ['Revenue', '678000.00'],
        ['Expenses net of other income', '-205000.00'],
        ['Net profit for the period', '473000.00'],
      ]);
      expect([income.checks[0].pass, ci.checks[0].pass]).toEqual([true, true]);
    });

    it('cash flow: no cash moved, so operating stays 338,000.00 and closing cash 1,790,500.00 (the payable line nets to zero and is left out); equity 1,400,000.00 to 1,873,000.00', async () => {
      const cash = await view('statements', 'cash-flow');
      expect(byKey(cash, 'cf:profit')).toBe('473000.00');
      expect(accountLines(cash, 'Operating activities')).toEqual([
        ['1200', '-150000.00'],
        ['2300', '10000.00'],
      ]);
      expect(byKey(cash, 'sub:operating')).toBe('338000.00');
      expect(byKey(cash, 'cf:change')).toBe('690500.00');
      expect(byKey(cash, 'cf:close')).toBe('1790500.00');
      const equity = await view('statements', 'equity');
      expect([byKey(equity, 'eq:open'), byKey(equity, 'eq:profit'), byKey(equity, 'eq:close')]).toEqual(['1400000.00', '473000.00', GOLDEN_REVERSAL_JULY.equity]);
      expect([cash.checks[0].pass, equity.checks[0].pass]).toEqual([true, true]);
    });

    it('trial balance: the original and its reversal are both posted and cancel (no row for 2100 or 5200), both totals 2,598,000.00, check 6 passes', async () => {
      const trial = await view('reports', 'trial-balance');
      const codes = (trial.table?.rows ?? []).filter((r) => !r.isTotal).map((r) => String(r.cells.code));
      expect(codes).not.toContain('2100');
      expect(codes).not.toContain('5200');
      expect((trial.table?.rows ?? []).find((r) => r.isTotal)?.cells).toMatchObject({ debit: '2598000.00', credit: '2598000.00' });
      expect(trial.checks.map((c) => c.pass)).toEqual([true]);
    });

    it('general ledger of accounts payable (2100) for July: G6 credits 60,000.00 on 15 Jul, its reversal debits 60,000.00 on 16 Jul, the closing balance is 0.00', async () => {
      const gl = await view('reports', 'general-ledger', `&accountId=${books.ids['2100']}`);
      const rows = gl.table!.rows;
      expect(rows[0]).toMatchObject({ id: 'opening', cells: { balance: '0.00' } });
      const lines = rows.filter((r) => r.id.startsWith('line-'));
      expect(lines.map((r) => [r.cells.date, r.cells.debit, r.cells.credit, r.cells.balance, r.entryId])).toEqual([
        ['2026-07-15', null, '60000.00', '60000.00', books.entries.G6.id],
        ['2026-07-16', '60000.00', null, '0.00', books.entries.G6R.id],
      ]);
      expect(rows[rows.length - 1]).toMatchObject({ id: 'closing', cells: { balance: '0.00' } });
    });

    it('profit by project: the reversal keeps the project of G6, so P1 has no cost left (profit 400,000.00), P2 278,000.00, and the rows add up to the net profit 473,000.00', async () => {
      const profit = await view('reports', 'profit-by-project');
      const rows = (profit.table?.rows ?? []).filter((r) => !r.isTotal);
      const project = (code: string) => rows.find((r) => String(r.cells.project).startsWith(code))?.cells;
      expect(project('P1')).toMatchObject({ revenue: '400000.00', costs: '0.00', profit: '400000.00' });
      expect(project('P2')).toMatchObject({ revenue: '278000.00', costs: '0.00', profit: '278000.00' });
      const total = rows.reduce((sum, r) => sum.plus(String(r.cells.profit)), dec(0));
      expect(total.toFixed(2)).toBe(GOLDEN_REVERSAL_JULY.netProfit);
      expect((profit.table?.rows ?? []).find((r) => r.isTotal)?.cells).toMatchObject({ profit: GOLDEN_REVERSAL_JULY.netProfit });
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------------- stage E: more entries and cases

/** Entries that are not golden: a USD entry on a PKR account, a pure exchange loss, a mixed entry, a tax asset and a tax payment. */
const EXTRA: GoldenEntry[] = [
  { id: 'E1', date: '2026-10-10', source: 'manual', usdRate: '280', description: 'USD entry on a PKR account', lines: [{ code: '1200', debit: '28000.00', usd: '100.00' }, { code: '4100', credit: '28000.00', usd: '100.00' }] },
  { id: 'E2', date: '2026-10-31', source: 'manual', description: 'Exchange loss paid from the PKR bank (cash and exchange lines only)', lines: [{ code: '4900', debit: '5000.00' }, { code: '1100', credit: '5000.00' }] },
  { id: 'E3', date: '2026-10-31', source: 'manual', description: 'Mixed entry: cash, exchange and income', lines: [{ code: '1100', debit: '3000.00' }, { code: '4900', credit: '1000.00' }, { code: '4100', credit: '2000.00' }] },
  { id: 'E4', date: '2026-10-12', source: 'manual', description: 'Income tax paid in advance', lines: [{ code: '1350', debit: '2000.00' }, { code: '1100', credit: '2000.00' }] },
  { id: 'E5', date: '2026-10-15', source: 'manual', description: 'Income tax paid', lines: [{ code: '2300', debit: '4000.00' }, { code: '1100', credit: '4000.00' }] },
  { id: 'E6', date: '2026-10-20', source: 'manual', description: 'Cash moved from the bank to the petty cash box (cash lines only, no exchange line)', lines: [{ code: '1120', debit: '1000.00' }, { code: '1100', credit: '1000.00' }] },
];
const TAX_ASSET: AccountMeta = { id: '', code: '1350', name: 'Income tax paid in advance', group: 'asset', role: 'tax_asset', isOci: false, isBank: false, parentId: null, isHeader: false, currency: 'PKR' };
/** A cash account by role only (no bank flag): the rule "cash = asset with role cash" must not need the flag. */
const PETTY_CASH: AccountMeta = { id: '', code: '1120', name: 'Petty cash', group: 'asset', role: 'cash', isOci: false, isBank: false, parentId: null, isHeader: false, currency: 'PKR' };

describe('the September and October entries and extra cases', () => {
  beforeAll(async () => {
    await postGolden(t, books, MARK_FINAL_ENTRIES); // two payroll entries (through the ledger port) and two manual ones
    await postGolden(t, books, EXTRA, [TAX_ASSET, PETTY_CASH]);
  }, 300000);

  const MORE: Array<[string, Window]> = [...WINDOWS, ['October alone', win('2026-10-01', '2026-10-31')], ['September to December', win('2026-09-01', '2026-12-31')], ['the whole ledger (1 Jan to 31 Dec 2026)', win('2026-01-01', '2026-12-31')]];

  it.each(MORE)('%s', async (_name, window) => {
    await expectSqlEqualsReference(window);
  });

  it('payroll entries made through the ledger port are posted like the others', async () => {
    const m2 = await prisma.journalEntry.findUniqueOrThrow({ where: { id: books.entries.M2.id } });
    expect([m2.source, m2.status]).toEqual(['payroll', 'posted']);
  });

  it('fxOnCash in October: the exchange loss paid from the PKR bank is a pure exchange entry (1100: -5,000.00); the mixed entry, the income entries and a cash-to-cash move are not', async () => {
    const accounts = await accountMetas(t);
    const october = figuresByCode(await data.figures(db, win('2026-10-01', '2026-10-31')), accounts);
    expect(october.get('1100')!.fxOnCash.toFixed(2)).toBe('-5000.00');
    expect(october.get('1110')?.fxOnCash.toFixed(2) ?? '0.00').toBe('0.00');
    expect(october.get('1100')!.inPeriod.toFixed(2)).toBe('91000.00'); // 100,000 + 3,000 - 2,000 - 4,000 - 5,000 - 1,000 (M3, E3, E4, E5, E2, E6)
    // the petty cash box is cash by its role alone, moved 1,000.00 in, and none of it is an exchange effect (no exchange line in E6)
    expect([october.get('1120')!.inPeriod.toFixed(2), october.get('1120')!.fxOnCash.toFixed(2)]).toEqual(['1000.00', '0.00']);
  });

  it('foreign is null on a PKR account even when it has lines of a USD entry (Module 9 counts them there)', async () => {
    const accounts = await accountMetas(t);
    const figures = figuresByCode(await data.figures(db, win('2026-10-01', '2026-10-31')), accounts);
    expect(figures.get('1200')!.foreign).toBeNull();
    expect(figures.get('1110')!.foreign?.toFixed(2)).toBe('1000.00');
    const m9 = await t.app.get(LedgerQueryService).balances({ to: '2026-10-31' }, [books.ids['1200']]);
    expect(m9.get(books.ids['1200'])!.foreign.toFixed(2)).toBe('100.00');
  });

  it('the figures still give balanced statements with every check passing, in each window above', async () => {
    const accounts = await accountMetas(t);
    for (const [name, window] of MORE) {
      const s = buildStatements(accounts, await data.figures(db, window), window);
      expect(s.checks.map((c) => [c.label, c.pass]).filter(([, pass]) => !pass), name).toEqual([]);
    }
  });

  it('taxPayable() in October: 2300 opens with 10,000.00, 4,000.00 is paid, closing 6,000.00; the tax asset 1350 adds 2,000.00', async () => {
    const rows = await data.taxPayable(db, '2026-10-01', '2026-10-31');
    expect(rows.map((r) => [r.code, r.kind, dec(r.beforeFrom).toFixed(2), dec(r.debits).toFixed(2), dec(r.credits).toFixed(2)])).toEqual([
      ['1350', 'tax_asset', '0.00', '2000.00', '0.00'],
      ['2300', 'tax_payable', '-10000.00', '4000.00', '0.00'],
    ]);
    const table = taxPayableTable(rows);
    expect(table.rows.map((r) => r.cells)).toEqual([
      { code: '1350', account: 'Income tax paid in advance', opening: '0.00', added: '2000.00', paid: '0.00', closing: '2000.00' },
      { code: '2300', account: 'Income tax payable', opening: '10000.00', added: '0.00', paid: '4000.00', closing: '6000.00' },
    ]);
  });

  it('an archived tax account with no balance and no movement is left out; one that has a balance or moved stays', async () => {
    await inRolledBackTransaction(prisma, async (tx) => {
      await tx.ledgerAccount.update({ where: { id: books.ids['1350'] }, data: { archivedAt: new Date() } });
      expect((await data.taxPayable(tx, '2026-07-01', '2026-08-31')).map((r) => r.code)).toEqual(['2300']); // 1350 has no line by 31 Aug
      expect((await data.taxPayable(tx, '2026-10-01', '2026-10-31')).map((r) => r.code)).toEqual(['1350', '2300']); // it moved in October
      expect((await data.taxPayable(tx, '2026-11-01', '2026-11-30')).map((r) => r.code)).toEqual(['1350', '2300']); // it still has a balance in November
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------------- periods, snapshots, finals

/** A statement of a month as a snapshot would store it. */
function storedStatement(type: FinancialStatementType, from: string, to: string) {
  const sections: FinancialStatementSectionView[] = [{ title: 'Assets', lines: [{ key: 'acc:x', code: '1100', label: 'Bank', depth: 0, amount: '100.00' }] }];
  const checks: FinancialStatementCheckView[] = [
    { label: 'Assets must equal liabilities plus equity', left: { label: 'Total assets', amount: '100.00' }, right: { label: 'Liabilities + equity', amount: '100.00' }, pass: true },
  ];
  return { sections, checks, sha: contentHash({ type, from, to, financeYearStartMonth: 7, sections, checks }) };
}

describe('periodStatus(), snapshotsFor(), latestSnapshot(), versions() and finalsFor()', () => {
  const at = (iso: string) => new Date(iso);

  beforeAll(async () => {
    // 2026-01: closed, reopened and closed again (two closes). 2026-02: closed once. 2026-03: waiting for approval. 2026-04: reopened.
    // 2026-05 has no row. These months hold no entries, so no other check of this file sees them.
    // A month becomes closed only together with its close_approved event in the SAME transaction (a database rule), so the rows are
    // written in one transaction here.
    await prisma.$transaction(async (tx) => {
      const period = (month: string, status: 'open' | 'closing' | 'closed', extra: { closedBy?: string; closedAt?: Date } = {}) => tx.financePeriod.create({ data: { month, status, ...extra } });
      await period('2026-01', 'closed', { closedBy: directorId, closedAt: at('2026-02-05T09:00:00Z') });
      await period('2026-02', 'closed', { closedBy: directorId, closedAt: at('2026-03-02T09:00:00Z') });
      await period('2026-03', 'closing');
      await period('2026-04', 'open');
      const events: Array<[string, string, string]> = [
        ['2026-01', 'close_requested', '2026-02-01T09:00:00Z'],
        ['2026-01', 'close_approved', '2026-02-02T09:00:00Z'],
        ['2026-01', 'reopened', '2026-02-03T09:00:00Z'],
        ['2026-01', 'close_requested', '2026-02-04T09:00:00Z'],
        ['2026-01', 'close_approved', '2026-02-05T09:00:00Z'],
        ['2026-02', 'close_requested', '2026-03-01T09:00:00Z'],
        ['2026-02', 'close_approved', '2026-03-02T09:00:00Z'],
        ['2026-03', 'close_requested', '2026-04-01T09:00:00Z'],
        ['2026-04', 'close_requested', '2026-05-01T09:00:00Z'],
        ['2026-04', 'close_approved', '2026-05-02T09:00:00Z'],
        ['2026-04', 'reopened', '2026-05-03T09:00:00Z'],
      ];
      await tx.financePeriodEvent.createMany({ data: events.map(([month, action, iso]) => ({ month, action, actorId: directorId, createdAt: at(iso) })) });
    });

    const row = (month: string, version: number, type: FinancialStatementType, over: { source?: 'close' | 'backfill'; createdBy?: string | null; rate?: boolean } = {}) => {
      const from = `${month}-01`;
      const to = lastDayOfMonth(month);
      const { sections, checks, sha } = storedStatement(type, from, to);
      const rate = over.rate ?? true;
      return {
        month,
        version,
        statementType: type,
        fromDate: dbDate(from),
        toDate: dbDate(to),
        financeYearStartMonth: 7,
        usdRate: rate ? '281.000000' : null,
        usdRateDate: rate ? dbDate(to) : null,
        content: JSON.parse(JSON.stringify({ sections, checks })),
        contentSha256: sha,
        source: over.source ?? 'close',
        createdBy: over.createdBy === undefined ? directorId : over.createdBy,
      };
    };
    await prisma.statementSnapshot.createMany({
      data: [
        ...FINANCIAL_STATEMENT_TYPES.map((type) => row('2026-01', 1, type)),
        row('2026-01', 2, 'balance-sheet', { source: 'backfill', createdBy: null, rate: false }),
        row('2026-01', 2, 'income', { source: 'backfill', createdBy: null, rate: false }),
      ],
    });
    const finalOf = (type: FinancialStatementType, from: string, to: string, markedAt: string) => {
      const { sections, checks, sha } = storedStatement(type, from, to);
      return { statementType: type, fromDate: dbDate(from), toDate: dbDate(to), financeYearStartMonth: 7, content: JSON.parse(JSON.stringify({ sections, checks })), contentSha256: sha, markedBy: directorId, markedAt: at(markedAt) };
    };
    await prisma.statementFinal.createMany({
      data: [
        finalOf('balance-sheet', '2026-01-01', '2026-02-28', '2026-03-03T10:00:00Z'),
        finalOf('balance-sheet', '2026-01-01', '2026-02-28', '2026-03-05T10:00:00Z'),
        finalOf('income', '2026-01-01', '2026-02-28', '2026-03-04T10:00:00Z'),
        finalOf('balance-sheet', '2026-01-01', '2026-01-31', '2026-03-06T10:00:00Z'),
      ],
    });
  }, 120000);

  it('periodStatus(): the status of every month asked for, in the order given, each once; a month with no row is open with no events', async () => {
    const rows = await data.periodStatus(db, ['2026-05', '2026-01', '2026-03', '2026-04', '2026-02', '2026-01']);
    expect(rows.map((r) => [r.month, r.status])).toEqual([
      ['2026-05', 'open'],
      ['2026-01', 'closed'],
      ['2026-03', 'closing'],
      ['2026-04', 'open'],
      ['2026-02', 'closed'],
    ]);
    expect(rows[0]).toEqual({ month: '2026-05', status: 'open', events: [], closedById: null, closedAt: null });
    expect(await data.periodStatus(db, [])).toEqual([]);
    await expect(data.periodStatus(db, ['2026-13'])).rejects.toThrow(RangeError);
  });

  it('periodStatus(): events in time order, who closed the month and when', async () => {
    const [jan, , , apr] = await data.periodStatus(db, ['2026-01', '2026-02', '2026-03', '2026-04']);
    expect(jan.events.map((e) => e.action)).toEqual(['close_requested', 'close_approved', 'reopened', 'close_requested', 'close_approved']);
    expect(jan.events[0].at).toBe('2026-02-01T09:00:00.000Z');
    expect(closeNumber(jan.events)).toBe(2);
    expect([jan.closedById, jan.closedAt]).toEqual([directorId, '2026-02-05T09:00:00.000Z']);
    expect(apr.events.map((e) => e.action)).toEqual(['close_requested', 'close_approved', 'reopened']);
    expect(apr.status).toBe('open'); // reopened
    expect(closeNumber(apr.events)).toBe(1);
  });

  it('periodStatus() of a whole range, the way the service will call it: every month between two days', async () => {
    const rows = await data.periodStatus(db, ['2026-01', '2026-02', '2026-03']);
    expect(rows.every((r) => r.status === 'closed')).toBe(false);
    expect(rows.map((r) => r.status)).toEqual(['closed', 'closed', 'closing']);
  });

  it('snapshotsFor(): every stored statement of the month, oldest version first, with the content and a hash that verifies', async () => {
    const rows = await data.snapshotsFor(db, '2026-01');
    expect(rows.map((r) => [r.version, r.type])).toEqual([
      [1, 'balance-sheet'],
      [1, 'cash-flow'],
      [1, 'comprehensive'],
      [1, 'equity'],
      [1, 'income'],
      [2, 'balance-sheet'],
      [2, 'income'],
    ]);
    const first = rows[0];
    expect(first).toMatchObject({ month: '2026-01', from: '2026-01-01', to: '2026-01-31', financeYearStartMonth: 7, usdRate: '281.000000', usdRateDate: '2026-01-31', source: 'close', createdById: directorId });
    expect(first.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(first.content.sections[0].lines[0]).toMatchObject({ code: '1100', amount: '100.00' });
    for (const r of rows) expect(verifySnapshot(r), `${r.type} v${r.version}`).toBe(true);
    const backfilled = rows[5];
    expect(backfilled).toMatchObject({ usdRate: null, usdRateDate: null, source: 'backfill', createdById: null });
    expect(await data.snapshotsFor(db, '2026-02')).toEqual([]);
  });

  it('latestSnapshot() and snapshotVersion(): the highest version of a type, or a named one, or null', async () => {
    expect((await data.latestSnapshot(db, '2026-01', 'balance-sheet'))?.version).toBe(2);
    expect((await data.latestSnapshot(db, '2026-01', 'cash-flow'))?.version).toBe(1);
    expect(await data.latestSnapshot(db, '2026-02', 'income')).toBeNull();
    expect((await data.snapshotVersion(db, '2026-01', 'balance-sheet', 1))?.source).toBe('close');
    expect(await data.snapshotVersion(db, '2026-01', 'balance-sheet', 3)).toBeNull();
    expect(await data.snapshotVersion(db, '2026-01', 'equity', 2)).toBeNull();
  });

  it('versions(): when, by whom (Emp-ID, never the UUID), from where and which types; v2 is the backfill with no approver', async () => {
    const versions = await data.versions(db, '2026-01');
    expect(versions).toHaveLength(2);
    expect(versions[0]).toMatchObject({ version: 1, byEmpId: 'ACV-0003', source: 'close', types: [...FINANCIAL_STATEMENT_TYPES] });
    expect(versions[1]).toMatchObject({ version: 2, byEmpId: null, source: 'backfill', types: ['balance-sheet', 'income'] });
    expect(JSON.stringify(versions)).not.toContain(directorId);
    expect(await data.versions(db, '2026-02')).toEqual([]);
  });

  it('the service output feeds the pure rules as it is: resolveSource() picks the current snapshot, and snapshotVersionState() knows v1 was superseded by the reopen', async () => {
    const periods = await data.periodStatus(db, ['2026-01']);
    const snapshots = await data.snapshotsFor(db, '2026-01');
    const input = { from: '2026-01-01', to: '2026-01-31', periods, snapshots, finals: [] as never[] };
    expect(resolveSource({ ...input, type: 'balance-sheet' })).toMatchObject({ source: 'snapshot', status: 'snapshot', version: 2, month: '2026-01' });
    // the cash flow has no version 2 yet: live, with the "still being prepared" notice
    expect(resolveSource({ ...input, type: 'cash-flow' })).toMatchObject({ source: 'live', status: 'draft', notice: 'The closed-month snapshot is still being prepared' });
    expect(resolveSource({ ...input, type: 'balance-sheet', version: 1 })).toMatchObject({ source: 'snapshot', version: 1, superseded: true });
    expect(snapshotVersionState(periods[0], 1)).toEqual({ current: false, supersededAt: '2026-02-03T09:00:00.000Z' });
    expect(snapshotVersionState(periods[0], 2)).toEqual({ current: true, supersededAt: null });
  });

  it('finalsFor(): the marks of exactly this type and range, the latest first, with the Director as an Emp-ID', async () => {
    const finals = await data.finalsFor(db, 'balance-sheet', '2026-01-01', '2026-02-28');
    expect(finals.map((f) => f.markedAt)).toEqual(['2026-03-05T10:00:00.000Z', '2026-03-03T10:00:00.000Z']);
    expect(finals[0]).toMatchObject({ type: 'balance-sheet', from: '2026-01-01', to: '2026-02-28', financeYearStartMonth: 7, usdRate: null, usdRateDate: null, markedById: directorId, markedByEmpId: 'ACV-0003' });
    for (const f of finals) expect(verifySnapshot(f)).toBe(true);
    expect((await data.finalsFor(db, 'income', '2026-01-01', '2026-02-28')).map((f) => f.type)).toEqual(['income']);
    expect(await data.finalsFor(db, 'equity', '2026-01-01', '2026-02-28')).toEqual([]);
    expect((await data.finalsFor(db, 'balance-sheet', '2026-01-01', '2026-01-31')).length).toBe(1);
    expect(await data.finalsFor(db, 'balance-sheet', '2026-01-01', '2026-03-31')).toEqual([]); // a different range is a different statement
  });

  it('the stored rows cannot be changed (insert-only): the service only reads', async () => {
    await expect(prisma.statementSnapshot.updateMany({ data: { source: 'backfill' } })).rejects.toThrow();
    await expect(prisma.statementFinal.deleteMany({})).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------------------------------------------------- aging "as at" a past day

describe('receivablesAging(asOf) and payablesDue(asOf) through the service', () => {
  it('two open invoices of one client (issued 20 Aug and 10 Jul): 100,000.00 in 0-30 days, 50,000.00 in 31-60 days; a payment dated later does not count as paid yet', async () => {
    const first = await makeInvoice(t, { issueDate: '2026-08-20', amount: '100000.00', partyName: 'Aging client A' });
    await makeInvoice(t, { issueDate: '2026-07-10', amount: '50000.00', partyId: first.partyId, pay: { date: '2026-09-05' } });
    const aging = await data.receivablesAging('2026-08-31');
    expect(aging.total).toBe(GOLDEN_REPORTS.agingExample.row.total);
    expect(aging.buckets.map((b) => [b.label, b.amount, b.count])).toEqual([
      ['0-30', '100000.00', 1],
      ['31-60', '50000.00', 1],
      ['61-90', '0.00', 0],
      ['90+', '0.00', 0],
    ]);
    expect(aging.items.map((i) => i.ageDays).sort((a, b) => a - b)).toEqual([11, 52]);
    // a month later the payment of 5 Sep counts: only the first invoice is open, now 41 days old
    const later = await data.receivablesAging('2026-09-30');
    expect(later.items.map((i) => [i.ageDays, i.openBase])).toEqual([[41, '100000.00']]);
    expect(later.buckets[1]).toMatchObject({ label: '31-60', amount: '100000.00' });
  });

  it('a bill of 30,000.00 due 15 Aug is 16 days overdue at 31 Aug', async () => {
    const vendor = await t.as(FINANCE).post(`${API}/parties`).send({ kind: 'vendor', name: 'Aging vendor', currency: 'PKR' });
    expect(vendor.status).toBe(201);
    const bill = await t.as(FINANCE).post(`${API}/bills`).send({ partyId: vendor.body.id, billDate: '2026-08-01', dueDate: '2026-08-15', currency: 'PKR', accountCode: '5200', description: 'Rent', total: '30000.00' });
    expect(bill.status).toBe(201);
    const approved = await t.as('ACV-0003').post(`${API}/journal-entries/${bill.body.entryId}/approve`).send({});
    expect(approved.status).toBe(200);
    const due = await data.payablesDue('2026-08-31');
    expect(due.total).toBe('30000.00');
    expect(due.items.map((i) => [i.partyName, i.overdueDays, i.openBase])).toEqual([['Aging vendor', 16, '30000.00']]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------- inside a transaction

describe('every read works inside a transaction client', () => {
  it('gives the same answers as the plain connection', async () => {
    const accounts = await data.accounts(db);
    const months = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05'];
    const taxView = (rows: Awaited<ReturnType<StatementDataService['taxPayable']>>) => rows.map((r) => [r.code, dec(r.beforeFrom).toFixed(2), dec(r.debits).toFixed(2), dec(r.credits).toFixed(2)]);
    await inRolledBackTransaction(prisma, async (tx) => {
      expect(await data.accounts(tx)).toEqual(accounts);
      for (const [name, window] of WINDOWS) expect(figureDifferences(await data.figures(tx, window), await data.figures(db, window), accounts), name).toEqual([]);
      expect(await data.rateOn(tx, '2026-08-15')).toEqual(await data.rateOn(db, '2026-08-15'));
      expect(await data.periodStatus(tx, months)).toEqual(await data.periodStatus(db, months));
      expect(await data.snapshotsFor(tx, '2026-01')).toEqual(await data.snapshotsFor(db, '2026-01'));
      expect(await data.latestSnapshot(tx, '2026-01', 'income')).toEqual(await data.latestSnapshot(db, '2026-01', 'income'));
      expect(await data.snapshotVersion(tx, '2026-01', 'income', 1)).toEqual(await data.snapshotVersion(db, '2026-01', 'income', 1));
      expect(await data.versions(tx, '2026-01')).toEqual(await data.versions(db, '2026-01'));
      expect(await data.finalsFor(tx, 'balance-sheet', '2026-01-01', '2026-02-28')).toEqual(await data.finalsFor(db, 'balance-sheet', '2026-01-01', '2026-02-28'));
      expect(taxView(await data.taxPayable(tx, '2026-07-01', '2026-10-31'))).toEqual(taxView(await data.taxPayable(db, '2026-07-01', '2026-10-31')));
      expect(await data.financeYearStartMonth(tx)).toBe(7);
      expect(await data.window(tx, '2026-07-01', '2026-08-31')).toEqual(W.julAug);
    });
  });

  it('sees what the transaction itself wrote (and nobody else can see it yet): a new account, a USD rate, a closed month, and a posted entry', async () => {
    const maker = await prisma.employee.findUniqueOrThrow({ where: { empId: FINANCE }, select: { id: true } });
    const november = win('2026-11-01', '2026-11-30');
    const accountsOutside = await accountMetas(t);
    const outsideBefore = {
      accounts: accountsOutside.length,
      rate: await data.rateOn(db, '2026-12-01'),
      period: (await data.periodStatus(db, ['2026-06']))[0].status,
      figures: await data.figures(db, november),
    };
    // November has no entry: the rows that exist only carry the balances of the earlier months forward
    expect(outsideBefore.figures.filter((f) => !f.inPeriod.isZero())).toEqual([]);
    const carried = (rows: typeof outsideBefore.figures, code: string) => rows.find((r) => books.codes[r.accountId] === code)!;

    await inRolledBackTransaction(prisma, async (tx) => {
      // a header account: 5300 gets a child, so it becomes a header in this transaction only
      await tx.ledgerAccount.create({ data: { code: '5310', name: 'Subscriptions (tx only)', group: 'expense', parentId: books.ids['5300'], statementRole: 'expense' } });
      const inside = await data.accounts(tx);
      expect(inside).toHaveLength(outsideBefore.accounts + 1);
      expect(inside.find((a) => a.code === '5300')!.isHeader).toBe(true);
      expect(inside.find((a) => a.code === '5310')).toMatchObject({ parentId: books.ids['5300'], isHeader: false, role: 'expense' });

      await tx.exchangeRate.create({ data: { currency: 'USD', rateDate: dbDate('2026-12-01'), rate: '290' } });
      expect(await data.rateOn(tx, '2026-12-01')).toEqual({ date: '2026-12-01', rate: '290.000000' });

      await tx.financePeriod.create({ data: { month: '2026-06', status: 'closed' } });
      await tx.financePeriodEvent.create({ data: { month: '2026-06', action: 'close_approved', actorId: directorId } });
      expect((await data.periodStatus(tx, ['2026-06']))[0]).toMatchObject({ status: 'closed', events: [{ action: 'close_approved' }] });

      const entry = await tx.journalEntry.create({
        data: {
          entryDate: dbDate('2026-11-10'),
          description: 'Written inside the transaction only',
          status: 'draft',
          totalBase: '1000.00',
          makerId: maker.id,
          lines: {
            create: [
              { lineNo: 1, accountId: books.ids['1100'], debit: '1000.00', baseDebit: '1000.00' },
              { lineNo: 2, accountId: books.ids['4100'], credit: '1000.00', baseCredit: '1000.00' },
            ],
          },
        },
      });
      // an entry goes draft -> waiting for approval -> posted (a database rule), the way the approval workflow does it
      await tx.journalEntry.update({ where: { id: entry.id }, data: { status: 'pending_approval', submittedAt: new Date(), requiredLevel: 2 } });
      await tx.journalEntry.update({ where: { id: entry.id }, data: { status: 'posted', postedAt: new Date(), approvedBy: directorId } });
      const rows = await data.figures(tx, november);
      expect(rows.filter((r) => !r.inPeriod.isZero()).map((r) => [books.codes[r.accountId], r.inPeriod.toFixed(2)]).sort()).toEqual([
        ['1100', '1000.00'],
        ['4100', '-1000.00'],
      ]);
      expect(carried(rows, '1100').uptoTo.minus(carried(outsideBefore.figures, '1100').uptoTo).toFixed(2)).toBe('1000.00');
      // the plain connection is a different session: it cannot see the uncommitted work
      expect((await data.figures(db, november)).filter((f) => !f.inPeriod.isZero())).toEqual([]);
      expect(await data.rateOn(db, '2026-12-01')).toEqual(outsideBefore.rate);
      expect((await data.periodStatus(db, ['2026-06']))[0].status).toBe(outsideBefore.period);
      expect(await data.accounts(db)).toHaveLength(outsideBefore.accounts);
    });

    // rolled back: nothing is left behind
    expect(figureDifferences(await data.figures(db, november), outsideBefore.figures, accountsOutside)).toEqual([]);
    expect(await data.rateOn(db, '2026-12-01')).toEqual(outsideBefore.rate);
    expect(await data.accounts(db)).toHaveLength(outsideBefore.accounts);
  });
});

// ---------------------------------------------------------------------------------------------------------------------- stage F: an exchange loss on an expense account

/** An exchange LOSS account of the EXPENSE group with the role `fx` (the database allows `fx` in the income and in the expense group). */
const FX_EXPENSE: AccountMeta = { id: '', code: '5990', name: 'Exchange loss', group: 'expense', role: 'fx', isOci: false, isBank: false, parentId: null, isHeader: false, currency: 'PKR' };
/** A pure exchange entry: the bank loses PKR 2,500.00 to an exchange loss booked on the expense account (a cash line and an fx line, nothing else). */
const FX_LOSS: GoldenEntry[] = [{ id: 'X1', date: '2026-12-15', source: 'manual', description: 'Exchange loss on the bank, booked on an expense account', lines: [{ code: '5990', debit: '2500.00' }, { code: '1100', credit: '2500.00' }] }];

describe('an exchange LOSS on cash booked on an EXPENSE account with role fx (the SQL rule is income OR expense, as the pure reference)', () => {
  const december = win('2026-12-01', '2026-12-31');
  const lineOf = (v: FinancialStatementView, label: string) => v.sections.flatMap((s) => s.lines).find((l) => l.label === label)?.amount;

  beforeAll(async () => {
    await postGolden(t, books, FX_LOSS, [FX_EXPENSE]);
  }, 300000);

  it('the account is an expense account with the role fx', async () => {
    const account = (await data.accounts(db)).find((a) => a.code === '5990');
    expect(account).toMatchObject({ group: 'expense', role: 'fx', isHeader: false });
  });

  // The later tests of this file (the aging reports) add invoices and bills that `books.posted` does not list, so the whole-figure comparison
  // of the earlier stages cannot be repeated here. What the exchange rule decides is `fxOnCash`, and only a pure exchange entry moves it:
  // an invoice or a bill never does, so it is compared account by account in every window; December holds nothing else, so there the
  // whole figures are compared with the pure reference of the loss entry alone.
  it.each([['December alone', december], ['September to December', win('2026-09-01', '2026-12-31')], ['the whole ledger (1 Jan to 31 Dec 2026)', win('2026-01-01', '2026-12-31')], ['a window after the loss (January 2027)', win('2027-01-01', '2027-01-31')]] as Array<[string, Window]>)(
    'fxOnCash of every account equals the pure reference: %s',
    async (_name, window) => {
      const accounts = await accountMetas(t);
      const sql = figuresByCode(await data.figures(db, window), accounts);
      const reference = figuresByCode(referenceFigures(books.posted, accounts, window), accounts);
      const differences = accounts.flatMap((a) => {
        const got = sql.get(a.code)?.fxOnCash.toFixed(2) ?? '0.00';
        const want = reference.get(a.code)?.fxOnCash.toFixed(2) ?? '0.00';
        return got === want ? [] : [`${a.code} fxOnCash: ${got} but expected ${want}`];
      });
      expect(differences).toEqual([]);
    },
  );

  it('December holds only the loss entry: every account has the figures of the pure reference of that entry alone', async () => {
    const accounts = await accountMetas(t);
    const sql = figuresByCode(await data.figures(db, december), accounts);
    const alone = figuresByCode(referenceFigures(FX_LOSS, accounts, december), accounts);
    for (const a of accounts) {
      const got = sql.get(a.code);
      const want = alone.get(a.code);
      expect([a.code, got?.inPeriod.toFixed(2) ?? '0.00', got?.fxOnCash.toFixed(2) ?? '0.00']).toEqual([a.code, want?.inPeriod.toFixed(2) ?? '0.00', want?.fxOnCash.toFixed(2) ?? '0.00']);
    }
  });

  it('fxOnCash: the bank carries -2,500.00 in December (a pure exchange entry: one cash line, one fx line); the expense account and the USD bank carry none; the month after has none', async () => {
    const accounts = await accountMetas(t);
    const dec2026 = figuresByCode(await data.figures(db, december), accounts);
    expect(dec2026.get('1100')!.fxOnCash.toFixed(2)).toBe('-2500.00');
    expect(dec2026.get('1100')!.inPeriod.toFixed(2)).toBe('-2500.00');
    expect(dec2026.get('5990')!.fxOnCash.toFixed(2)).toBe('0.00');
    expect(dec2026.get('5990')!.inPeriod.toFixed(2)).toBe('2500.00');
    expect(dec2026.get('1110')?.fxOnCash.toFixed(2) ?? '0.00').toBe('0.00');
    const january = figuresByCode(await data.figures(db, win('2027-01-01', '2027-01-31')), accounts);
    expect(january.get('1100')!.fxOnCash.toFixed(2)).toBe('0.00'); // a window that does not hold the entry: the effect is not carried forward
  });

  it('the cash flow of December: the loss is the "effect of exchange rate changes on cash" line, added back in operating activities, so operating cash is 0.00 and cash falls by 2,500.00', async () => {
    const accounts = await accountMetas(t);
    const s = buildStatements(accounts, await data.figures(db, december), december);
    expect(s.cashFlow.totals.fxEffect.toFixed(2)).toBe('-2500.00');
    expect(s.cashFlow.totals.fxAdjustment.toFixed(2)).toBe('2500.00');
    expect(s.cashFlow.totals.profit.toFixed(2)).toBe('-2500.00');
    expect(s.cashFlow.totals.operating.toFixed(2)).toBe('0.00');
    expect(s.cashFlow.totals.netChange.toFixed(2)).toBe('-2500.00');
    expect(s.checks.map((c) => [c.label, c.pass]).filter(([, pass]) => !pass)).toEqual([]);
  });

  it('through the real endpoint: GET /statements/cash-flow for December gives the same lines, in PKR, and check 3 passes', async () => {
    const res = await t.as(DIRECTOR).get(`${API}/statements/cash-flow?from=2026-12-01&to=2026-12-31`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const view = res.body as FinancialStatementView;
    expect(view.currency).toBe('PKR');
    expect(lineOf(view, 'Effect of exchange rate changes on cash')).toBe('-2500.00');
    expect(lineOf(view, 'Add back: unrealised exchange loss on cash')).toBe('2500.00');
    expect(lineOf(view, 'Net profit for the period')).toBe('-2500.00');
    expect(lineOf(view, 'Net cash from operating activities')).toBe('0.00');
    expect(lineOf(view, 'Net decrease in cash')).toBe('-2500.00');
    expect(view.checks).toHaveLength(1);
    expect(view.checks[0].pass).toBe(true);
    expect(view.warnings.map((w) => w.code)).not.toContain('unmapped_account');
  });
});
