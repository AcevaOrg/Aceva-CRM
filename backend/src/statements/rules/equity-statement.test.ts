import { describe, expect, it } from 'vitest';
import { money } from '../../common/money';
import { buildBalanceSheet } from './balance-sheet';
import { buildCashFlow } from './cash-flow';
import { buildComprehensiveIncome } from './comprehensive-income';
import { buildEquityStatement, type EquityStatement } from './equity-statement';
import { figuresFromLines, lineFactsFromEntries, type EntryStatus } from './figures-from-lines.testkit';
import {
  GOLDEN_ACCOUNTS,
  GOLDEN_ACCOUNTS_WITH_OCI,
  GOLDEN_BAD_CHART,
  GOLDEN_ENTRIES,
  GOLDEN_G6_REVERSAL,
  GOLDEN_JUL_AUG,
  GOLDEN_JULY,
  GOLDEN_MARK_FINAL,
  GOLDEN_OCI_ADDON,
  GOLDEN_OCI_ENTRY,
  GOLDEN_REVERSAL_JULY,
  GOLDEN_UNPOSTED_ENTRY,
  GOLDEN_WINDOWS,
  MARK_FINAL_ENTRIES,
  goldenF1Figures,
  type ExpectedEquityStatement,
  type GoldenEntry,
} from './golden-fixtures';
import { allChecksPass, closingEquityCheck, listChecks, statementChecks, type StatementCheckSet } from './statement-checks';
import { referenceCashFlow, referenceEquity } from './statement-reference.testkit';
import { acct, checkAsStrings, fig, goldenFigures, pairs, sectionNamed, withAccount } from './statement-test-helpers.testkit';
import type { AccountFigures, AccountMeta, Window } from './statement-types';

/** An equity statement in the shape of the golden constants. */
function asExpected(eq: EquityStatement): ExpectedEquityStatement {
  const t = eq.totals;
  return {
    start: money(t.start),
    profit: money(t.profit),
    oci: money(t.oci),
    totalComprehensiveIncome: money(t.totalComprehensiveIncome),
    sharesIssued: money(t.sharesIssued),
    dividends: money(t.dividends),
    other: money(t.other),
    end: money(t.end),
  };
}

const MOVEMENTS = 'Movements';
const golden = (window: Window, extra: readonly GoldenEntry[] = [], accounts: readonly AccountMeta[] = GOLDEN_ACCOUNTS) => buildEquityStatement(accounts, goldenFigures(window, extra, accounts));
const linesOf = (eq: EquityStatement) => pairs(sectionNamed(eq.sections, MOVEMENTS));

describe('equity statement: the golden set, 1 Jul to 31 Aug 2026 (design 4.7 and 4.19)', () => {
  it('fixture F1 (typed from the design) gives the statement of the design', () => {
    expect(asExpected(buildEquityStatement(GOLDEN_ACCOUNTS, goldenF1Figures()))).toEqual(GOLDEN_JUL_AUG.equity);
  });

  it('the figures worked out from the 17 entries give the same statement', () => {
    expect(asExpected(golden(GOLDEN_WINDOWS.julAug))).toEqual(GOLDEN_JUL_AUG.equity);
  });

  it('start 1,400,000.00; profit 408,500.00; OCI 0; total comprehensive income 408,500.00; shares issued 200,000.00; dividends (50,000.00); end 1,958,500.00', () => {
    expect(linesOf(golden(GOLDEN_WINDOWS.julAug))).toEqual([
      ['Equity at the start of the period', '1400000.00'],
      ['Profit for the period', '408500.00'],
      ['Other comprehensive income', '0.00'],
      ['Total comprehensive income', '408500.00'],
      ['Shares issued', '200000.00'],
      ['Dividends', '-50000.00'],
      ['Equity at the end of the period', '1958500.00'],
    ]);
  });

  it('the opening equity holds the profit of earlier periods: 1,000,000.00 capital + 300,000.00 retained earnings + 100,000.00 profit of June', () => {
    expect(money(golden(GOLDEN_WINDOWS.julAug).totals.start)).toBe('1400000.00');
  });

  it('there is one section and the keys are the ones the screen uses; the end line is the only total', () => {
    const eq = golden(GOLDEN_WINDOWS.julAug);
    expect(eq.sections.map((s) => s.title)).toEqual([MOVEMENTS]);
    expect(sectionNamed(eq.sections, MOVEMENTS).lines.map((l) => l.key)).toEqual(['eq:open', 'eq:profit', 'eq:oci', 'eq:tci', 'eq:shares', 'eq:div', 'eq:close']);
    expect(sectionNamed(eq.sections, MOVEMENTS).lines.filter((l) => l.isTotal).map((l) => l.key)).toEqual(['eq:close']);
    expect(sectionNamed(eq.sections, MOVEMENTS).lines.filter((l) => l.isSubtotal).map((l) => l.key)).toEqual(['eq:open', 'eq:tci']);
  });

  it('the lines add up: the end is the start plus the lines between', () => {
    const t = golden(GOLDEN_WINDOWS.julAug).totals;
    expect(t.end.equals(t.start.plus(t.profit).plus(t.oci).plus(t.sharesIssued).plus(t.dividends).plus(t.other))).toBe(true);
    expect(t.totalComprehensiveIncome.equals(t.profit.plus(t.oci))).toBe(true);
  });

  it('the closing equity is the total equity of the balance sheet (check 4)', () => {
    const figures = goldenFigures(GOLDEN_WINDOWS.julAug);
    expect(buildEquityStatement(GOLDEN_ACCOUNTS, figures).totals.end.equals(buildBalanceSheet(GOLDEN_ACCOUNTS, figures, GOLDEN_WINDOWS.julAug).totals.equity)).toBe(true);
  });

  it('the profit is the net profit of the comprehensive income statement', () => {
    const figures = goldenFigures(GOLDEN_WINDOWS.julAug);
    const eq = buildEquityStatement(GOLDEN_ACCOUNTS, figures);
    const ci = buildComprehensiveIncome(GOLDEN_ACCOUNTS, figures);
    expect(eq.totals.profit.equals(ci.totals.netProfit)).toBe(true);
    expect(eq.totals.oci.equals(ci.totals.oci)).toBe(true);
    expect(eq.totals.totalComprehensiveIncome.equals(ci.totals.totalComprehensiveIncome)).toBe(true);
  });
});

describe('equity statement: the other windows of the golden set', () => {
  it('July alone: start 1,400,000.00, profit 413,000.00, end 1,813,000.00; shares and dividends are shown as 0.00', () => {
    expect(asExpected(golden(GOLDEN_WINDOWS.july))).toEqual(GOLDEN_JULY.equity);
    expect(linesOf(golden(GOLDEN_WINDOWS.july))).toEqual([
      ['Equity at the start of the period', '1400000.00'],
      ['Profit for the period', '413000.00'],
      ['Other comprehensive income', '0.00'],
      ['Total comprehensive income', '413000.00'],
      ['Shares issued', '0.00'],
      ['Dividends', '0.00'],
      ['Equity at the end of the period', '1813000.00'],
    ]);
  });

  it('August alone (worked by hand): from 1,813,000.00 a loss of 4,500.00, capital 200,000.00 and dividends (50,000.00) give 1,958,500.00', () => {
    expect(asExpected(golden(GOLDEN_WINDOWS.august))).toEqual({
      start: '1813000.00',
      profit: '-4500.00',
      oci: '0.00',
      totalComprehensiveIncome: '-4500.00',
      sharesIssued: '200000.00',
      dividends: '-50000.00',
      other: '0.00',
      end: '1958500.00',
    });
  });

  it('1 May to 30 Jun 2026 (worked by hand): the opening balances are "Other movements in retained earnings", a line shown only because it is not zero', () => {
    const eq = golden(GOLDEN_WINDOWS.previousOfJulAug);
    expect(asExpected(eq)).toEqual({
      start: '0.00',
      profit: '100000.00',
      oci: '0.00',
      totalComprehensiveIncome: '100000.00',
      sharesIssued: '1000000.00',
      dividends: '0.00',
      other: '300000.00',
      end: '1400000.00',
    });
    expect(linesOf(eq).map(([label]) => label)).toContain('Other movements in retained earnings');
    expect(sectionNamed(eq.sections, MOVEMENTS).lines.map((l) => l.key)).toContain('eq:other');
  });

  it('the mark-final dataset, 1 Sep to 31 Oct 2026: from 0.00 to 540,000.00', () => {
    const w = GOLDEN_WINDOWS.septOct;
    const eq = buildEquityStatement(GOLDEN_ACCOUNTS, goldenFigures(w, [], GOLDEN_ACCOUNTS, MARK_FINAL_ENTRIES));
    expect(asExpected(eq)).toEqual(GOLDEN_MARK_FINAL.equity);
    expect(linesOf(eq)).toEqual([
      ['Equity at the start of the period', '0.00'],
      ['Profit for the period', '40000.00'],
      ['Other comprehensive income', '0.00'],
      ['Total comprehensive income', '40000.00'],
      ['Shares issued', '500000.00'],
      ['Dividends', '0.00'],
      ['Equity at the end of the period', '540000.00'],
    ]);
  });

  it('every window ends at the balance-sheet equity and agrees with the independent reference totals', () => {
    const cases: Array<[Window, readonly GoldenEntry[]]> = [
      [GOLDEN_WINDOWS.julAug, GOLDEN_ENTRIES],
      [GOLDEN_WINDOWS.july, GOLDEN_ENTRIES],
      [GOLDEN_WINDOWS.august, GOLDEN_ENTRIES],
      [GOLDEN_WINDOWS.previousOfJulAug, GOLDEN_ENTRIES],
      [GOLDEN_WINDOWS.septOct, MARK_FINAL_ENTRIES],
    ];
    for (const [w, base] of cases) {
      const figures = goldenFigures(w, [], GOLDEN_ACCOUNTS, base);
      const eq = buildEquityStatement(GOLDEN_ACCOUNTS, figures);
      const ref = referenceEquity(GOLDEN_ACCOUNTS, figures);
      const name = `${w.from} to ${w.to}`;
      expect(eq.totals.end.equals(buildBalanceSheet(GOLDEN_ACCOUNTS, figures, w).totals.equity), `${name}: end = balance-sheet equity`).toBe(true);
      expect([eq.totals.start, eq.totals.profit, eq.totals.oci, eq.totals.sharesIssued, eq.totals.dividends, eq.totals.other, eq.totals.end].map((d) => money(d)), `${name}: reference`).toEqual(
        [ref.start, ref.profit, ref.oci, ref.sharesIssued, ref.dividends, ref.other, ref.end].map((d) => money(d)),
      );
    }
  });

  it('the start of one window is the end of the window before it (July to August)', () => {
    expect(money(golden(GOLDEN_WINDOWS.august).totals.start)).toBe(money(golden(GOLDEN_WINDOWS.july).totals.end));
  });
});

describe('equity statement: draft, pending and rejected entries never count', () => {
  const baseline = asExpected(golden(GOLDEN_WINDOWS.julAug));
  for (const status of ['draft', 'pending_approval', 'rejected'] as EntryStatus[]) {
    it(`an entry that is ${status} changes nothing`, () => {
      const lines = [...lineFactsFromEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS), ...lineFactsFromEntries([GOLDEN_UNPOSTED_ENTRY], GOLDEN_ACCOUNTS, status)];
      expect(asExpected(buildEquityStatement(GOLDEN_ACCOUNTS, figuresFromLines(lines, GOLDEN_WINDOWS.julAug)))).toEqual(baseline);
    });
  }
});

describe('equity statement: the reversal of G6 (a posted reversal dated 16 Jul)', () => {
  it('July: profit 473,000.00 and equity 1,873,000.00', () => {
    const eq = golden(GOLDEN_WINDOWS.july, [GOLDEN_G6_REVERSAL]);
    expect(money(eq.totals.profit)).toBe(GOLDEN_REVERSAL_JULY.netProfit);
    expect(money(eq.totals.start)).toBe('1400000.00');
    expect(money(eq.totals.end)).toBe(GOLDEN_REVERSAL_JULY.equity);
  });
});

describe('equity statement: other comprehensive income (the G17 add-on, 3500 flagged is_oci)', () => {
  const eq = golden(GOLDEN_WINDOWS.julAug, [GOLDEN_OCI_ENTRY], GOLDEN_ACCOUNTS_WITH_OCI);

  it('OCI 20,000.00, total comprehensive income 428,500.00, end 1,978,500.00', () => {
    expect(money(eq.totals.oci)).toBe(GOLDEN_OCI_ADDON.equity.oci);
    expect(money(eq.totals.end)).toBe(GOLDEN_OCI_ADDON.equity.end);
    expect(money(eq.totals.totalComprehensiveIncome)).toBe(GOLDEN_OCI_ADDON.comprehensive.totalComprehensiveIncome);
    expect(money(eq.totals.profit)).toBe(GOLDEN_OCI_ADDON.comprehensive.netProfit);
  });

  it('the OCI reserve is on the OCI line, not in "Other movements": shares and dividends are unchanged and no "other" line appears', () => {
    expect(linesOf(eq)).toEqual([
      ['Equity at the start of the period', '1400000.00'],
      ['Profit for the period', '408500.00'],
      ['Other comprehensive income', '20000.00'],
      ['Total comprehensive income', '428500.00'],
      ['Shares issued', '200000.00'],
      ['Dividends', '-50000.00'],
      ['Equity at the end of the period', '1978500.00'],
    ]);
  });

  it('the closing equity is the balance-sheet equity (assets 2,488,500.00 less liabilities 510,000.00)', () => {
    const figures = goldenFigures(GOLDEN_WINDOWS.julAug, [GOLDEN_OCI_ENTRY], GOLDEN_ACCOUNTS_WITH_OCI);
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS_WITH_OCI, figures, GOLDEN_WINDOWS.julAug);
    expect(money(bs.totals.equity)).toBe(GOLDEN_OCI_ADDON.balanceSheet.equity);
    expect(eq.totals.end.equals(bs.totals.equity)).toBe(true);
  });

  it('the OCI flag wins over the role: an OCI account with role share_capital, or with no role, still feeds the OCI line', () => {
    for (const role of ['share_capital', 'dividends', null] as const) {
      const accounts = withAccount(GOLDEN_ACCOUNTS_WITH_OCI, '3500', { role });
      const result = buildEquityStatement(accounts, goldenFigures(GOLDEN_WINDOWS.julAug, [GOLDEN_OCI_ENTRY], accounts));
      expect(money(result.totals.oci), String(role)).toBe('20000.00');
      expect(money(result.totals.sharesIssued), String(role)).toBe('200000.00');
    }
  });
});

describe('equity statement: which line each equity account feeds', () => {
  const equityAccount = (id: string, code: string, role: AccountMeta['role'], over: Partial<AccountMeta> = {}) => acct({ id, code, name: id, group: 'equity', role, ...over });

  it('share capital (both 3100 and 3200) feeds "Shares issued", dividends feeds "Dividends", the rest feeds "Other movements"', () => {
    const accounts = [
      equityAccount('cap1', '3100', 'share_capital'),
      equityAccount('cap2', '3200', 'share_capital'),
      equityAccount('ret', '3300', 'retained_earnings'),
      equityAccount('div', '3400', 'dividends'),
      equityAccount('res', '3600', 'other_equity'),
      equityAccount('none', '3700', null),
    ];
    const eq = buildEquityStatement(accounts, [
      fig('cap1', { inPeriod: -100 }),
      fig('cap2', { inPeriod: -20 }),
      fig('ret', { inPeriod: -3 }),
      fig('div', { inPeriod: 7 }),
      fig('res', { inPeriod: -2 }),
      fig('none', { inPeriod: -1 }),
    ]);
    expect(asExpected(eq)).toEqual({
      start: '0.00',
      profit: '0.00',
      oci: '0.00',
      totalComprehensiveIncome: '0.00',
      sharesIssued: '120.00',
      dividends: '-7.00',
      other: '6.00',
      end: '119.00',
    });
  });

  it('a role that does not fit equity (bad data) still lands in "Other movements": no equity account can fall out of the statement', () => {
    const eq = buildEquityStatement([equityAccount('odd', '3800', 'fixed_asset')], [fig('odd', { inPeriod: -50 })]);
    expect(money(eq.totals.other)).toBe('50.00');
    expect(money(eq.totals.end)).toBe('50.00');
  });

  it('a heading account is skipped, even when it holds a figure; its children are counted', () => {
    const accounts = [equityAccount('hdr', '3000', null, { isHeader: true }), equityAccount('cap', '3100', 'share_capital', { parentId: 'hdr' })];
    const eq = buildEquityStatement(accounts, [fig('hdr', { beforeFrom: -999, inPeriod: -999 }), fig('cap', { beforeFrom: -10, inPeriod: -5 })]);
    expect(money(eq.totals.start)).toBe('10.00');
    expect(money(eq.totals.sharesIssued)).toBe('5.00');
    expect(money(eq.totals.end)).toBe('15.00');
  });

  it('money paid back to the owners (a debit on share capital) is a negative "Shares issued"', () => {
    const eq = buildEquityStatement([equityAccount('cap', '3100', 'share_capital')], [fig('cap', { beforeFrom: -100, inPeriod: 30 })]);
    expect(money(eq.totals.sharesIssued)).toBe('-30.00');
    expect(money(eq.totals.end)).toBe('70.00');
  });

  it('a profit and loss account feeds the profit only; the profit of earlier periods is in the opening equity', () => {
    const accounts = [equityAccount('cap', '3100', 'share_capital'), acct({ id: 'rev', code: '4100', group: 'income', role: 'revenue' }), acct({ id: 'exp', code: '5100', group: 'expense', role: 'expense' })];
    const eq = buildEquityStatement(accounts, [fig('cap', { beforeFrom: -1000, inPeriod: 0 }), fig('rev', { beforeFrom: -300, inPeriod: -200 }), fig('exp', { beforeFrom: 100, inPeriod: 50 })]);
    expect(money(eq.totals.start)).toBe('1200.00'); // 1,000 capital + 300 revenue - 100 costs of earlier periods
    expect(money(eq.totals.profit)).toBe('150.00');
    expect(money(eq.totals.end)).toBe('1350.00');
  });

  it('a posting on a profit and loss heading is still counted in the profit (the profit is taken by group, as on the balance sheet)', () => {
    const accounts = [acct({ id: 'hdr', code: '4000', group: 'income', isHeader: true })];
    expect(money(buildEquityStatement(accounts, [fig('hdr', { beforeFrom: -10, inPeriod: -25 })]).totals.profit)).toBe('25.00');
    expect(money(buildEquityStatement(accounts, [fig('hdr', { beforeFrom: -10, inPeriod: -25 })]).totals.start)).toBe('10.00');
  });

  it('no accounts and no figures: every line is 0.00, with no minus sign, and there is no "Other movements" line', () => {
    const eq = buildEquityStatement([], []);
    expect(linesOf(eq).every(([, amount]) => amount === '0.00')).toBe(true);
    expect(sectionNamed(eq.sections, MOVEMENTS).lines.map((l) => l.key)).not.toContain('eq:other');
  });
});

describe('the six checks fed from the two builders (checks 3 and 4; design 4.10)', () => {
  /** What the service will do: build the cash flow and the equity statement, hand their closing figures to the checks. */
  function checksFromBuilders(accounts: readonly AccountMeta[], figures: readonly AccountFigures[], window: Window): StatementCheckSet {
    return statementChecks(accounts, figures, window, {
      cash: buildCashFlow(accounts, figures).totals.end,
      equity: buildEquityStatement(accounts, figures).totals.end,
    });
  }
  const asStrings = (set: StatementCheckSet) => listChecks(set).map(checkAsStrings);

  it('1 Jul to 31 Aug: the six checks are exactly the table of the design (check 3: 1,876,000.00 against 1,876,000.00; check 4: 1,958,500.00 against 1,958,500.00)', () => {
    const set = checksFromBuilders(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug), GOLDEN_WINDOWS.julAug);
    expect(asStrings(set)).toEqual(GOLDEN_JUL_AUG.checks);
    expect(allChecksPass(listChecks(set))).toBe(true);
  });

  it('the typed fixture F1 gives the same six checks', () => {
    expect(asStrings(checksFromBuilders(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug))).toEqual(GOLDEN_JUL_AUG.checks);
  });

  it('July alone', () => {
    expect(asStrings(checksFromBuilders(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.july), GOLDEN_WINDOWS.july))).toEqual(GOLDEN_JULY.checks);
  });

  it('the mark-final dataset: every check passes, so it may be marked final', () => {
    const w = GOLDEN_WINDOWS.septOct;
    const set = checksFromBuilders(GOLDEN_ACCOUNTS, goldenFigures(w, [], GOLDEN_ACCOUNTS, MARK_FINAL_ENTRIES), w);
    expect(asStrings(set)).toEqual(GOLDEN_MARK_FINAL.checks);
    expect(allChecksPass(listChecks(set))).toBe(true);
  });

  it('the OCI add-on: all six checks pass; closing cash 1,876,000.00, closing equity 1,978,500.00', () => {
    const w = GOLDEN_WINDOWS.julAug;
    const set = checksFromBuilders(GOLDEN_ACCOUNTS_WITH_OCI, goldenFigures(w, [GOLDEN_OCI_ENTRY], GOLDEN_ACCOUNTS_WITH_OCI), w);
    expect(allChecksPass(listChecks(set))).toBe(GOLDEN_OCI_ADDON.allChecksPass);
    expect(checkAsStrings(set['cash-flow'])).toMatchObject({ left: { amount: '1876000.00' }, right: { amount: '1876000.00' }, pass: true });
    expect(checkAsStrings(set.equity)).toMatchObject({ left: { amount: GOLDEN_OCI_ADDON.equity.end }, right: { amount: GOLDEN_OCI_ADDON.balanceSheet.equity }, pass: true });
    expect(checkAsStrings(set['balance-sheet'])).toMatchObject({ left: { amount: GOLDEN_OCI_ADDON.balanceSheet.assets }, right: { amount: GOLDEN_OCI_ADDON.balanceSheet.liabilitiesAndEquity }, pass: true });
  });

  it('the reversal of G6 (July): all six checks pass; closing cash 1,790,500.00, closing equity 1,873,000.00', () => {
    const w = GOLDEN_WINDOWS.july;
    const set = checksFromBuilders(GOLDEN_ACCOUNTS, goldenFigures(w, [GOLDEN_G6_REVERSAL]), w);
    expect(allChecksPass(listChecks(set))).toBe(true);
    expect(checkAsStrings(set['cash-flow'])).toMatchObject({ left: { amount: GOLDEN_JULY.cashFlow.end }, right: { amount: GOLDEN_JULY.cashFlow.end } });
    expect(checkAsStrings(set.equity)).toMatchObject({ left: { amount: GOLDEN_REVERSAL_JULY.equity }, right: { amount: GOLDEN_REVERSAL_JULY.equity } });
  });

  it('August alone and the compare date 30 Jun 2026 (the old finance year): all six checks pass', () => {
    for (const w of [GOLDEN_WINDOWS.august, GOLDEN_WINDOWS.previousOfJulAug]) {
      const set = checksFromBuilders(GOLDEN_ACCOUNTS, goldenFigures(w), w);
      expect(allChecksPass(listChecks(set)), `${w.from} to ${w.to}`).toBe(true);
    }
  });

  it('a calendar finance year (starting January): the six checks still pass', () => {
    const w: Window = { from: '2026-07-01', to: '2026-08-31', fyStart: '2026-01-01', fyStartMonth: 1 };
    expect(allChecksPass(listChecks(checksFromBuilders(GOLDEN_ACCOUNTS, goldenFigures(w), w)))).toBe(true);
  });

  it('draft, pending and rejected entries change none of the six checks', () => {
    const baseline = asStrings(checksFromBuilders(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug), GOLDEN_WINDOWS.julAug));
    for (const status of ['draft', 'pending_approval', 'rejected'] as EntryStatus[]) {
      const lines = [...lineFactsFromEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS), ...lineFactsFromEntries([GOLDEN_UNPOSTED_ENTRY], GOLDEN_ACCOUNTS, status)];
      const figures = figuresFromLines(lines, GOLDEN_WINDOWS.julAug);
      expect(asStrings(checksFromBuilders(GOLDEN_ACCOUNTS, figures, GOLDEN_WINDOWS.julAug)), status).toEqual(baseline);
    }
  });

  it('a bad chart (2500 with no role): check 3 fails with 1,376,000.00 against 1,876,000.00, check 4 and the other four still pass, so "Mark final" is refused', () => {
    const w = GOLDEN_WINDOWS.julAug;
    const accounts = withAccount(GOLDEN_ACCOUNTS, GOLDEN_BAD_CHART.code, { role: null });
    const set = checksFromBuilders(accounts, goldenFigures(w, [], accounts), w);
    expect(set['cash-flow'].pass).toBe(GOLDEN_BAD_CHART.check3.pass);
    expect(checkAsStrings(set['cash-flow'])).toMatchObject({ left: { amount: GOLDEN_BAD_CHART.check3.left }, right: { amount: GOLDEN_BAD_CHART.check3.right } });
    for (const key of ['balance-sheet', 'income', 'equity', 'comprehensive', 'trial-balance'] as const) expect(set[key].pass, key).toBe(true);
    expect(allChecksPass(listChecks(set))).toBe(false);
  });

  it('the builders feed the checks exactly as the independent references do, in every window', () => {
    const cases: Array<[Window, readonly GoldenEntry[], readonly GoldenEntry[]]> = [
      [GOLDEN_WINDOWS.julAug, GOLDEN_ENTRIES, []],
      [GOLDEN_WINDOWS.july, GOLDEN_ENTRIES, [GOLDEN_G6_REVERSAL]],
      [GOLDEN_WINDOWS.august, GOLDEN_ENTRIES, []],
      [GOLDEN_WINDOWS.previousOfJulAug, GOLDEN_ENTRIES, []],
      [GOLDEN_WINDOWS.septOct, MARK_FINAL_ENTRIES, []],
    ];
    for (const [w, base, extra] of cases) {
      const figures = goldenFigures(w, extra, GOLDEN_ACCOUNTS, base);
      const reference = statementChecks(GOLDEN_ACCOUNTS, figures, w, { cash: referenceCashFlow(GOLDEN_ACCOUNTS, figures).end, equity: referenceEquity(GOLDEN_ACCOUNTS, figures).end });
      expect(asStrings(checksFromBuilders(GOLDEN_ACCOUNTS, figures, w)), `${w.from} to ${w.to}`).toEqual(asStrings(reference));
    }
  });

  it('check 4 fails when the closing equity cannot be reached: figures whose windows do not add up (opening + movement is not the balance)', () => {
    const accounts = [
      acct({ id: 'bank', code: '1100', group: 'asset', role: 'cash', isBank: true }),
      acct({ id: 'cap', code: '3100', group: 'equity', role: 'share_capital' }),
    ];
    const window: Window = { from: '2026-07-01', to: '2026-07-31', fyStart: '2026-07-01', fyStartMonth: 7 };
    // the capital account says -100 before the window and -50 in it, but -200 at the end: the statement ends at 150, the balance sheet shows 200
    const figures = [fig('bank', { beforeFrom: 100, inPeriod: 50, uptoTo: 200 }), fig('cap', { beforeFrom: -100, inPeriod: -50, uptoTo: -200 })];
    const set = statementChecks(accounts, figures, window, { cash: buildCashFlow(accounts, figures).totals.end, equity: buildEquityStatement(accounts, figures).totals.end });
    expect(closingEquityCheck(buildEquityStatement(accounts, figures).totals.end, buildBalanceSheet(accounts, figures, window)).pass).toBe(false);
    expect(set.equity.pass).toBe(false);
    expect(checkAsStrings(set.equity).left).toEqual({ label: 'Closing equity (this statement)', amount: '150.00' });
    expect(checkAsStrings(set.equity).right).toEqual({ label: 'Total equity (balance sheet)', amount: '200.00' });
    expect(set['cash-flow'].pass).toBe(false);
  });
});
