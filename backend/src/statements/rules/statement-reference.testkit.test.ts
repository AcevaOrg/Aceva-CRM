import { describe, expect, it } from 'vitest';
import { money } from '../../common/money';
import { buildBalanceSheet } from './balance-sheet';
import {
  GOLDEN_ACCOUNTS,
  GOLDEN_ACCOUNTS_WITH_OCI,
  GOLDEN_BAD_CHART,
  GOLDEN_JUL_AUG,
  GOLDEN_JULY,
  GOLDEN_MARK_FINAL,
  GOLDEN_OCI_ADDON,
  GOLDEN_OCI_ENTRY,
  GOLDEN_WINDOWS,
  MARK_FINAL_ENTRIES,
  goldenF1Figures,
  type ExpectedCashFlow,
  type ExpectedEquityStatement,
} from './golden-fixtures';
import { figuresFromLines, type LineFact } from './figures-from-lines.testkit';
import { referenceCashFlow, referenceEquity, type ReferenceCashFlow, type ReferenceEquity } from './statement-reference.testkit';
import { allChecksPass, listChecks, statementChecks } from './statement-checks';
import { acct, goldenFigures, posting, withAccount } from './statement-test-helpers.testkit';
import { windowOf, type AccountMeta } from './statement-types';

const cashFlowStrings = (r: ReferenceCashFlow) => ({
  start: money(r.start),
  operating: money(r.operating),
  investing: money(r.investing),
  financing: money(r.financing),
  fxEffect: money(r.fxEffect),
  netChange: money(r.netChange),
  end: money(r.end),
});

const expectedCashFlow = (e: ExpectedCashFlow) => ({ start: e.start, operating: e.operating.net, investing: e.investing.net, financing: e.financing.net, fxEffect: e.fxEffect, netChange: e.netChange, end: e.end });

const equityStrings = (r: ReferenceEquity) => ({ start: money(r.start), profit: money(r.profit), oci: money(r.oci), sharesIssued: money(r.sharesIssued), dividends: money(r.dividends), other: money(r.other), end: money(r.end) });
const expectedEquity = (e: ExpectedEquityStatement) => ({ start: e.start, profit: e.profit, oci: e.oci, sharesIssued: e.sharesIssued, dividends: e.dividends, other: e.other, end: e.end });

/**
 * The references are what the cash-flow and equity builders of task A2b are tested against, so they are checked against the
 * hand-worked numbers of the design here.
 */
describe('the reference cash flow gives the totals of the design', () => {
  it('1 Jul to 31 Aug: operating 273,000.00, investing (150,000.00), financing 650,000.00, exchange 3,000.00, net 776,000.00, 1,100,000.00 to 1,876,000.00', () => {
    expect(cashFlowStrings(referenceCashFlow(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug)))).toEqual(expectedCashFlow(GOLDEN_JUL_AUG.cashFlow));
    expect(cashFlowStrings(referenceCashFlow(GOLDEN_ACCOUNTS, goldenF1Figures()))).toEqual(expectedCashFlow(GOLDEN_JUL_AUG.cashFlow));
  });

  it('July alone: operating 338,000.00, net increase 690,500.00, end 1,790,500.00', () => {
    expect(cashFlowStrings(referenceCashFlow(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.july)))).toEqual(expectedCashFlow(GOLDEN_JULY.cashFlow));
  });

  it('the mark-final dataset: operating 100,000.00, financing 500,000.00, closing 600,000.00', () => {
    const w = GOLDEN_WINDOWS.septOct;
    expect(cashFlowStrings(referenceCashFlow(GOLDEN_ACCOUNTS, goldenFigures(w, [], GOLDEN_ACCOUNTS, MARK_FINAL_ENTRIES)))).toEqual(expectedCashFlow(GOLDEN_MARK_FINAL.cashFlow));
  });

  it('OCI add-on: operating 293,000.00 (with the non-cash OCI line), investing (170,000.00), net increase unchanged 776,000.00', () => {
    const r = referenceCashFlow(GOLDEN_ACCOUNTS_WITH_OCI, goldenFigures(GOLDEN_WINDOWS.julAug, [GOLDEN_OCI_ENTRY], GOLDEN_ACCOUNTS_WITH_OCI));
    const a = GOLDEN_OCI_ADDON.cashFlow;
    expect(cashFlowStrings(r)).toMatchObject({ operating: a.operating, investing: a.investing, financing: a.financing, netChange: a.netChange, end: a.end });
  });

  it('bad chart (2500 with no role): financing 150,000.00, net increase 276,000.00, closing 1,376,000.00', () => {
    const accounts = withAccount(GOLDEN_ACCOUNTS, GOLDEN_BAD_CHART.code, { role: null });
    const r = referenceCashFlow(accounts, goldenFigures(GOLDEN_WINDOWS.julAug, [], accounts));
    expect(cashFlowStrings(r)).toMatchObject({ financing: GOLDEN_BAD_CHART.cashFlow.financing, netChange: GOLDEN_BAD_CHART.cashFlow.netChange, end: GOLDEN_BAD_CHART.cashFlow.end });
  });
});

describe('the reference equity statement gives the totals of the design', () => {
  it('1 Jul to 31 Aug: 1,400,000.00 + 408,500.00 + 200,000.00 - 50,000.00 = 1,958,500.00', () => {
    expect(equityStrings(referenceEquity(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug)))).toEqual(expectedEquity(GOLDEN_JUL_AUG.equity));
    expect(equityStrings(referenceEquity(GOLDEN_ACCOUNTS, goldenF1Figures()))).toEqual(expectedEquity(GOLDEN_JUL_AUG.equity));
  });

  it('July alone: 1,400,000.00 to 1,813,000.00', () => {
    expect(equityStrings(referenceEquity(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.july)))).toEqual(expectedEquity(GOLDEN_JULY.equity));
  });

  it('the mark-final dataset: 0 to 540,000.00', () => {
    const w = GOLDEN_WINDOWS.septOct;
    expect(equityStrings(referenceEquity(GOLDEN_ACCOUNTS, goldenFigures(w, [], GOLDEN_ACCOUNTS, MARK_FINAL_ENTRIES)))).toEqual(expectedEquity(GOLDEN_MARK_FINAL.equity));
  });

  it('OCI add-on: OCI 20,000.00, end 1,978,500.00', () => {
    const r = referenceEquity(GOLDEN_ACCOUNTS_WITH_OCI, goldenFigures(GOLDEN_WINDOWS.julAug, [GOLDEN_OCI_ENTRY], GOLDEN_ACCOUNTS_WITH_OCI));
    expect(equityStrings(r)).toMatchObject({ oci: GOLDEN_OCI_ADDON.equity.oci, end: GOLDEN_OCI_ADDON.equity.end });
  });
});

describe('over many generated ledgers: a fully mapped chart passes all six checks; one unmapped account that moved fails check 3', () => {
  const accounts: AccountMeta[] = [
    acct({ id: 'bank', code: '1100', group: 'asset', role: 'cash', isBank: true }),
    acct({ id: 'bank2', code: '1105', group: 'asset', role: 'cash' }),
    acct({ id: 'recv', code: '1200', group: 'asset', role: 'receivable' }),
    acct({ id: 'fixed', code: '1500', group: 'asset', role: 'fixed_asset' }),
    acct({ id: 'accdep', code: '1590', group: 'asset', role: 'accumulated_depreciation' }),
    acct({ id: 'pay', code: '2100', group: 'liability', role: 'payable' }),
    acct({ id: 'loan', code: '2500', group: 'liability', role: 'loan' }),
    acct({ id: 'cap', code: '3100', group: 'equity', role: 'share_capital' }),
    acct({ id: 're', code: '3300', group: 'equity', role: 'retained_earnings' }),
    acct({ id: 'div', code: '3400', group: 'equity', role: 'dividends' }),
    acct({ id: 'oci', code: '3500', group: 'equity', role: 'other_equity', isOci: true }),
    acct({ id: 'rev', code: '4100', group: 'income', role: 'revenue' }),
    acct({ id: 'fx', code: '4900', group: 'income', role: 'fx' }),
    acct({ id: 'exp', code: '5100', group: 'expense', role: 'expense' }),
    acct({ id: 'fin', code: '5860', group: 'expense', role: 'finance_cost' }),
  ];
  const flags = new Map(accounts.map((a) => [a.id, { isCash: a.role === 'cash', isFx: a.role === 'fx' }]));

  /** A small deterministic generator (mulberry32, no Math.random): the same ledgers every run. */
  function generator(seed: number) {
    let a = seed;
    return (n: number) => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) % n;
    };
  }

  function ledger(seed: number): LineFact[] {
    const next = generator(seed);
    const lines: LineFact[] = [];
    for (let i = 0; i < 40; i++) {
      const debit = accounts[next(accounts.length)];
      let credit = accounts[next(accounts.length)];
      if (credit.id === debit.id) credit = accounts[(accounts.indexOf(credit) + 1) % accounts.length];
      const day = 1 + next(28);
      const month = 5 + next(5); // May to September 2026
      const date = `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const amount = (1 + next(9999)) / 100;
      for (const l of posting(`e${seed}-${i}`, date, debit.id, credit.id, amount.toFixed(2))) lines.push({ ...l, ...flags.get(l.accountId)! });
    }
    return lines;
  }

  const w = windowOf('2026-07-01', '2026-08-31', 7);

  for (let seed = 1; seed <= 25; seed++) {
    it(`ledger ${seed}`, () => {
      const figures = figuresFromLines(ledger(seed), w);
      const bs = buildBalanceSheet(accounts, figures, w);
      expect(referenceCashFlow(accounts, figures).end.equals(bs.totals.cash)).toBe(true);
      expect(referenceEquity(accounts, figures).end.equals(bs.totals.equity)).toBe(true);
      const set = statementChecks(accounts, figures, w, { cash: referenceCashFlow(accounts, figures).end, equity: referenceEquity(accounts, figures).end });
      expect(allChecksPass(listChecks(set))).toBe(true);
      expect(bs.totals.assets.equals(bs.totals.liabilitiesAndEquity)).toBe(true);

      // Take the role away from an account that moved in the period: the closing cash no longer reaches the bank balance.
      // (The OCI account is left out: an OCI account with no role is still in the "oci" bucket.)
      const moved = figures.find((f) => ['recv', 'fixed', 'accdep', 'pay', 'loan', 'cap', 're', 'div'].includes(f.accountId) && !f.inPeriod.isZero());
      expect(moved, 'the generated ledger moves at least one balance-sheet account').toBeDefined();
      const unmapped = accounts.map((a) => (a.id === moved!.accountId ? { ...a, role: null } : a));
      const bad = statementChecks(unmapped, figures, w, { cash: referenceCashFlow(unmapped, figures).end, equity: referenceEquity(unmapped, figures).end });
      expect(bad['cash-flow'].pass, `${moved!.accountId} without a role`).toBe(false);
      expect(bad['balance-sheet'].pass).toBe(true);
      expect(bad.equity.pass).toBe(true);
    });
  }
});
