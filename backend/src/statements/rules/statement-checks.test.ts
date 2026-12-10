import { describe, expect, it } from 'vitest';
import { dec, money } from '../../common/money';
import {
  allChecksPass,
  balanceSheetCheck,
  closingCashCheck,
  closingEquityCheck,
  incomeProfitCheck,
  listChecks,
  netProfitCheck,
  statementChecks,
  trialBalanceCheck,
  unmappedAccountWarnings,
  usdNotRevaluedWarning,
  type StatementCheckSet,
} from './statement-checks';
import { buildBalanceSheet } from './balance-sheet';
import { buildComprehensiveIncome } from './comprehensive-income';
import { buildTrialBalance } from './trial-balance';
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
  GOLDEN_OCI_ENTRY,
  GOLDEN_UNPOSTED_ENTRY,
  GOLDEN_WINDOWS,
  MARK_FINAL_ENTRIES,
  goldenF1Figures,
  type ExpectedCheck,
  type GoldenEntry,
} from './golden-fixtures';
import { referenceCashFlow, referenceEquity } from './statement-reference.testkit';
import { acct, checkAsStrings, fig, goldenFigures, withAccount } from './statement-test-helpers.testkit';
import { windowOf, type AccountFigures, type AccountMeta, type Window } from './statement-types';

/** All six checks of a window, the closing cash and closing equity coming from the independent references. */
function checksFor(accounts: readonly AccountMeta[], figures: AccountFigures[], window: Window): StatementCheckSet {
  return statementChecks(accounts, figures, window, { cash: referenceCashFlow(accounts, figures).end, equity: referenceEquity(accounts, figures).end });
}

const asStrings = (set: StatementCheckSet) => listChecks(set).map(checkAsStrings);

describe('the six checks on the golden set (design 4.10 and 4.19)', () => {
  it('1 Jul to 31 Aug: labels, left and right amounts and pass, exactly as the design table', () => {
    const set = checksFor(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug), GOLDEN_WINDOWS.julAug);
    expect(asStrings(set)).toEqual(GOLDEN_JUL_AUG.checks);
  });

  it('the typed fixture F1 gives the same six checks', () => {
    const set = checksFor(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug);
    expect(asStrings(set)).toEqual(GOLDEN_JUL_AUG.checks);
  });

  it('July alone', () => {
    const set = checksFor(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.july), GOLDEN_WINDOWS.july);
    expect(asStrings(set)).toEqual(GOLDEN_JULY.checks);
  });

  it('the mark-final dataset: every check passes, so it may be marked final', () => {
    const w = GOLDEN_WINDOWS.septOct;
    const set = checksFor(GOLDEN_ACCOUNTS, goldenFigures(w, [], GOLDEN_ACCOUNTS, MARK_FINAL_ENTRIES), w);
    expect(asStrings(set)).toEqual(GOLDEN_MARK_FINAL.checks);
    expect(allChecksPass(listChecks(set))).toBe(true);
  });

  it('with the reversal of G6, the OCI add-on, and at 30 Jun (compare date) every check still passes', () => {
    const cases: Array<[string, readonly AccountMeta[], readonly GoldenEntry[], Window]> = [
      ['reversal of G6, July', GOLDEN_ACCOUNTS, [GOLDEN_G6_REVERSAL], GOLDEN_WINDOWS.july],
      ['OCI add-on, 1 Jul to 31 Aug', GOLDEN_ACCOUNTS_WITH_OCI, [GOLDEN_OCI_ENTRY], GOLDEN_WINDOWS.julAug],
      ['the compare date 30 Jun', GOLDEN_ACCOUNTS, [], GOLDEN_WINDOWS.previousOfJulAug],
    ];
    for (const [name, accounts, extra, w] of cases) {
      const set = checksFor(accounts, goldenFigures(w, extra, accounts), w);
      expect(allChecksPass(listChecks(set)), name).toBe(true);
    }
  });

  it('check 2 names the day the finance year began (1 Jul 2025 at the compare date, 1 Jan 2026 for a calendar year)', () => {
    const compare = checksFor(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.previousOfJulAug), GOLDEN_WINDOWS.previousOfJulAug);
    expect(compare.income.left.label).toBe('Profit from 1 Jul 2025 (income statement)');
    const w = windowOf('2026-07-01', '2026-08-31', 1);
    const calendar = checksFor(GOLDEN_ACCOUNTS, goldenFigures(w), w);
    expect(calendar.income.left.label).toBe('Profit from 1 Jan 2026 (income statement)');
    expect(calendar.income.pass).toBe(true);
  });

  it('the set is keyed by statement and listed in the order 1 to 6', () => {
    const set = checksFor(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug);
    expect(Object.keys(set).sort()).toEqual(['balance-sheet', 'cash-flow', 'comprehensive', 'equity', 'income', 'trial-balance']);
    expect(listChecks(set).map((c) => c.label)).toEqual(GOLDEN_JUL_AUG.checks.map((c) => c.label));
    expect(set['cash-flow'].label).toBe('Closing cash must equal cash and bank on the balance sheet');
    expect(set['trial-balance'].label).toBe('Total debits must equal total credits');
  });

  it('the amounts are Decimals compared exactly: the design numbers 2,468,500.00 / 1,876,000.00 / 408,500.00', () => {
    const set = checksFor(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug);
    expect(set['balance-sheet'].left.amount.toFixed(2)).toBe('2468500.00');
    expect(set['cash-flow'].left.amount.toFixed(2)).toBe('1876000.00');
    expect(set.income.right.amount.toFixed(2)).toBe('408500.00');
  });
});

describe('draft, pending and rejected entries never count', () => {
  const baseline = asStrings(checksFor(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug), GOLDEN_WINDOWS.julAug));

  for (const status of ['draft', 'pending_approval', 'rejected'] as EntryStatus[]) {
    it(`an entry that is ${status} changes no amount in any check`, () => {
      const lines = [...lineFactsFromEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS), ...lineFactsFromEntries([GOLDEN_UNPOSTED_ENTRY], GOLDEN_ACCOUNTS, status)];
      const figures = figuresFromLines(lines, GOLDEN_WINDOWS.julAug);
      expect(asStrings(checksFor(GOLDEN_ACCOUNTS, figures, GOLDEN_WINDOWS.julAug))).toEqual(baseline);
    });
  }
});

describe('a failing chart: an account with no role fails check 3 while checks 1, 2, 4, 5 (and 6) still hold', () => {
  const w = GOLDEN_WINDOWS.julAug;

  it('the loan account 2500 with no role: closing cash 1,376,000.00 against bank 1,876,000.00', () => {
    const accounts = withAccount(GOLDEN_ACCOUNTS, GOLDEN_BAD_CHART.code, { role: null });
    const set = checksFor(accounts, goldenFigures(w, [], accounts), w);
    expect(checkAsStrings(set['cash-flow'])).toEqual({
      label: 'Closing cash must equal cash and bank on the balance sheet',
      left: { label: 'Closing cash (cash flow)', amount: GOLDEN_BAD_CHART.check3.left },
      right: { label: 'Cash and bank (balance sheet)', amount: GOLDEN_BAD_CHART.check3.right },
      pass: false,
    });
    expect(set['balance-sheet'].pass).toBe(true);
    expect(set.income.pass).toBe(true);
    expect(set.equity.pass).toBe(true);
    expect(set.comprehensive.pass).toBe(true);
    expect(set['trial-balance'].pass).toBe(true);
    expect(allChecksPass(listChecks(set))).toBe(false);
  });

  it('the warning names the account: "2500 Loans has movements but no statement role"', () => {
    const accounts = withAccount(GOLDEN_ACCOUNTS, '2500', { role: null });
    const warnings = unmappedAccountWarnings(accounts, goldenFigures(w, [], accounts));
    expect(warnings).toEqual([{ code: 'unmapped_account', message: GOLDEN_BAD_CHART.warningMessage, accountId: 'acc-2500' }]);
  });

  const missingRoles: Array<[string, string, string]> = [
    // [account, why it matters, the closing cash the cash flow reaches without it]
    ['1500', 'investing (purchase of equipment) is missing', '2026000.00'],
    ['3100', 'financing (shares issued) is missing', '1676000.00'],
    ['3400', 'financing (dividends) is missing', '1926000.00'],
    ['1200', 'working capital (receivable) is missing', '2026000.00'],
    ['2300', 'working capital (tax payable) is missing', '1866000.00'],
    ['1590', 'the depreciation add-back is missing', '1868500.00'],
  ];
  for (const [code, why, closing] of missingRoles) {
    it(`no role on ${code}: ${why}; check 3 fails with closing cash ${closing}`, () => {
      const accounts = withAccount(GOLDEN_ACCOUNTS, code, { role: null });
      const set = checksFor(accounts, goldenFigures(w, [], accounts), w);
      expect(set['cash-flow'].left.amount.toFixed(2)).toBe(closing);
      expect(set['cash-flow'].right.amount.toFixed(2)).toBe('1876000.00');
      expect(set['cash-flow'].pass).toBe(false);
      for (const key of ['balance-sheet', 'income', 'equity', 'comprehensive', 'trial-balance'] as const) expect(set[key].pass, key).toBe(true);
    });
  }

  it('a missing role on an account that did not move in the period does not fail check 3 (3300 retained earnings, 1300, 2400)', () => {
    for (const code of ['3300', '1300', '2400', '3200', '5300']) {
      const accounts = withAccount(GOLDEN_ACCOUNTS, code, { role: null });
      expect(checksFor(accounts, goldenFigures(w, [], accounts), w)['cash-flow'].pass, code).toBe(true);
    }
  });

  it('a bank account with no role is still cash, so check 3 holds', () => {
    const accounts = withAccount(withAccount(GOLDEN_ACCOUNTS, '1100', { role: null }), '1110', { role: null });
    expect(checksFor(accounts, goldenFigures(w, [], accounts), w)['cash-flow'].pass).toBe(true);
  });

  it('the whole chart unmapped: check 3 fails, the other five hold (income and expense accounts need no role)', () => {
    const accounts = GOLDEN_ACCOUNTS.map((a) => ({ ...a, role: null }));
    const set = checksFor(accounts, goldenFigures(w, [], accounts), w);
    expect(set['cash-flow'].pass).toBe(false);
    for (const key of ['balance-sheet', 'income', 'equity', 'comprehensive', 'trial-balance'] as const) expect(set[key].pass, key).toBe(true);
  });

  it('a WRONG role (not a missing one) is invisible to every check: a loan mapped as a payable keeps all six green (design risk 1)', () => {
    const accounts = withAccount(GOLDEN_ACCOUNTS, '2500', { role: 'other_liability' });
    const set = checksFor(accounts, goldenFigures(w, [], accounts), w);
    expect(allChecksPass(listChecks(set))).toBe(true);
    expect(unmappedAccountWarnings(accounts, goldenFigures(w, [], accounts))).toEqual([]);
  });

  it('the golden chart has no unmapped account: no warning', () => {
    expect(unmappedAccountWarnings(GOLDEN_ACCOUNTS, goldenFigures(w))).toEqual([]);
  });
});

describe('every check fails when fed deliberately inconsistent figures', () => {
  const w = windowOf('2026-07-01', '2026-07-31', 7);
  const bank = acct({ id: '1100', code: '1100', group: 'asset', role: 'cash', isBank: true });
  const revenue = acct({ id: '4100', code: '4100', group: 'income', role: 'revenue' });

  it('check 1: only 1100 with uptoTo 100.00 and nothing else gives left 100.00, right 0.00', () => {
    const c = balanceSheetCheck([bank], [fig('1100', { uptoTo: '100.00' })]);
    expect(checkAsStrings(c)).toEqual({
      label: 'Assets must equal liabilities plus equity',
      left: { label: 'Total assets', amount: '100.00' },
      right: { label: 'Liabilities + equity', amount: '0.00' },
      pass: false,
    });
  });

  it('check 1 fails by one paisa (exact equality, no tolerance)', () => {
    const accounts = [bank, acct({ id: 'cap', code: '3100', group: 'equity', role: 'share_capital' })];
    expect(balanceSheetCheck(accounts, [fig('1100', { uptoTo: '100.00' }), fig('cap', { uptoTo: '-99.99' })]).pass).toBe(false);
    expect(balanceSheetCheck(accounts, [fig('1100', { uptoTo: '100.00' }), fig('cap', { uptoTo: '-100.00' })]).pass).toBe(true);
  });

  it('check 1 reads the figures of every account of the group, headers too: a posting on a header shows red', () => {
    const accounts = [bank, acct({ id: 'hdr', code: '1000', group: 'asset', isHeader: true }), acct({ id: 'cap', code: '3100', group: 'equity', role: 'share_capital' })];
    const figures = [fig('1100', { uptoTo: '100' }), fig('hdr', { uptoTo: '25' }), fig('cap', { uptoTo: '-100' })];
    expect(balanceSheetCheck(accounts, figures).pass).toBe(false);
  });

  it('check 2: a profit and loss figure that disagrees with the balance sheet route gives left 500.00, right 1,000.00', () => {
    const accounts = [bank, revenue];
    const figures = [fig('1100', { uptoTo: '1000' }), fig('4100', { uptoTo: '-1000', fyToDate: '-500', beforeFy: '0' })];
    const bs = buildBalanceSheet(accounts, figures, w);
    const c = incomeProfitCheck(accounts, figures, w, bs);
    expect(checkAsStrings(c)).toEqual({
      label: 'Profit must equal the current-year profit in equity',
      left: { label: 'Profit from 1 Jul 2026 (income statement)', amount: '500.00' },
      right: { label: 'Current-year profit (balance sheet)', amount: '1000.00' },
      pass: false,
    });
  });

  it('check 2 also fails when the split between prior-year and current-year profit is wrong', () => {
    const accounts = [bank, revenue];
    const figures = [fig('1100', { uptoTo: '1000' }), fig('4100', { uptoTo: '-1000', beforeFy: '-100', fyToDate: '-1000' })];
    const c = incomeProfitCheck(accounts, figures, w, buildBalanceSheet(accounts, figures, w));
    expect(c.pass).toBe(false);
  });

  it('check 3: closing cash that differs by one paisa fails', () => {
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug);
    expect(closingCashCheck(dec('1876000.00'), bs).pass).toBe(true);
    expect(closingCashCheck(dec('1875999.99'), bs).pass).toBe(false);
    expect(closingCashCheck(dec('1876000.01'), bs).pass).toBe(false);
  });

  it('check 4: closing equity that differs fails; 1,958,500.00 passes', () => {
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug);
    expect(closingEquityCheck(dec('1958500.00'), bs).pass).toBe(true);
    expect(closingEquityCheck(dec('1958400.00'), bs).pass).toBe(false);
    expect(checkAsStrings(closingEquityCheck(dec('1958400.00'), bs)).left).toEqual({ label: 'Closing equity (this statement)', amount: '1958400.00' });
  });

  it('check 5: a profit and loss account in no income-statement section (a header with a posting) fails', () => {
    const accounts = [revenue, acct({ id: 'hdr', code: '4000', group: 'income', isHeader: true })];
    const c = netProfitCheck(buildComprehensiveIncome(accounts, [fig('4100', { inPeriod: '-100' }), fig('hdr', { inPeriod: '-25' })]));
    expect(checkAsStrings(c)).toEqual({
      label: 'Net profit must match the income statement',
      left: { label: 'Net profit (this statement)', amount: '125.00' },
      right: { label: 'Net profit (income statement)', amount: '100.00' },
      pass: false,
    });
  });

  it('check 6: debits that do not equal credits fail', () => {
    const c = trialBalanceCheck(buildTrialBalance([bank], [fig('1100', { uptoTo: '100' })]));
    expect(checkAsStrings(c)).toEqual({
      label: 'Total debits must equal total credits',
      left: { label: 'Total debits', amount: '100.00' },
      right: { label: 'Total credits', amount: '0.00' },
      pass: false,
    });
  });

  it('a ledger with nothing in it passes every check (0.00 = 0.00)', () => {
    const set = checksFor(GOLDEN_ACCOUNTS, [], GOLDEN_WINDOWS.julAug);
    expect(allChecksPass(listChecks(set))).toBe(true);
  });

  it('allChecksPass is false as soon as one check is red, true for none', () => {
    const set = checksFor(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug);
    const list = listChecks(set);
    expect(allChecksPass(list)).toBe(true);
    expect(allChecksPass([...list.slice(0, 5), { ...list[5], pass: false }])).toBe(false);
    expect(allChecksPass([])).toBe(true);
  });
});

describe('the expected check constants of the fixtures', () => {
  it('every expected check of the base set has equal sides and the six labels of the design', () => {
    const labels = GOLDEN_JUL_AUG.checks.map((c: ExpectedCheck) => c.label);
    expect(labels).toHaveLength(6);
    for (const c of GOLDEN_JUL_AUG.checks) expect(money(c.left.amount)).toBe(money(c.right.amount));
  });
});

describe('warning unmapped_account', () => {
  it('is raised for an account with a movement or a balance and no role, ordered by code', () => {
    const accounts = [
      acct({ id: 'b', code: '2500', group: 'liability', name: 'Loans' }),
      acct({ id: 'a', code: '1500', group: 'asset', name: 'Equipment' }),
      acct({ id: 'c', code: '1600', group: 'asset', name: 'Quiet', role: null }),
    ];
    const warnings = unmappedAccountWarnings(accounts, [fig('b', { inPeriod: '-5', uptoTo: '-5' }), fig('a', { uptoTo: '9' }), fig('c', {})]);
    expect(warnings.map((x) => [x.code, x.message, x.accountId])).toEqual([
      ['unmapped_account', '1500 Equipment has movements but no statement role', 'a'],
      ['unmapped_account', '2500 Loans has movements but no statement role', 'b'],
    ]);
  });

  it('counts a movement in the period even when the balance is zero, and a balance with no movement', () => {
    const accounts = [acct({ id: 'm', code: '1', group: 'asset', name: 'Moved' }), acct({ id: 'h', code: '2', group: 'asset', name: 'Held' })];
    const warnings = unmappedAccountWarnings(accounts, [fig('m', { inPeriod: '5', uptoTo: '0' }), fig('h', { inPeriod: '0', uptoTo: '5' })]);
    expect(warnings.map((x) => x.accountId)).toEqual(['m', 'h']);
  });

  it('is not raised for an account with a role, a header, or an account that never moved', () => {
    const accounts = [
      acct({ id: 'r', group: 'asset', role: 'receivable' }),
      acct({ id: 'h', group: 'asset', isHeader: true }),
      acct({ id: 'z', group: 'asset' }),
      acct({ id: 'inc', group: 'income', role: 'revenue' }),
    ];
    expect(unmappedAccountWarnings(accounts, [fig('r', { uptoTo: '5' }), fig('h', { uptoTo: '5' }), fig('inc', { uptoTo: '-5' })])).toEqual([]);
  });

  it('also names an income or expense account with no role (it counts as revenue or expense, but the accountant should map it)', () => {
    const accounts = [acct({ id: 'i', code: '4100', group: 'income', name: 'Services' })];
    expect(unmappedAccountWarnings(accounts, [fig('i', { inPeriod: '-5' })])).toHaveLength(1);
  });
});

describe('warning usd_not_revalued', () => {
  const accounts: AccountMeta[] = [
    acct({ id: 'usd', code: '1110', group: 'asset', role: 'cash', isBank: true, currency: 'USD', name: 'Bank: USD' }),
    acct({ id: 'pkr', code: '1100', group: 'asset', role: 'cash', isBank: true }),
  ];
  const holding = [fig('usd', { uptoTo: '281000', foreign: '1000' })];

  it('is raised when the month of `to` has no revaluation and a USD bank account holds USD: "USD balances were not revalued in November 2026"', () => {
    expect(usdNotRevaluedWarning({ to: '2026-11-19', accounts, figures: holding, revaluedInMonth: false })).toEqual({
      code: 'usd_not_revalued',
      message: 'USD balances were not revalued in November 2026',
    });
  });

  it('is not raised when the month was revalued', () => {
    expect(usdNotRevaluedWarning({ to: '2026-08-31', accounts, figures: holding, revaluedInMonth: true })).toBeNull();
  });

  it('is not raised when no USD bank account holds USD (zero balance, no figures, or a null foreign balance)', () => {
    expect(usdNotRevaluedWarning({ to: '2026-08-31', accounts, figures: [fig('usd', { foreign: '0' })], revaluedInMonth: false })).toBeNull();
    expect(usdNotRevaluedWarning({ to: '2026-08-31', accounts, figures: [], revaluedInMonth: false })).toBeNull();
    expect(usdNotRevaluedWarning({ to: '2026-08-31', accounts, figures: [fig('usd', { uptoTo: '5' })], revaluedInMonth: false })).toBeNull();
  });

  it('only a USD BANK account counts: a USD receivable is not revalued by M9, so it never triggers the warning', () => {
    const receivable = [acct({ id: 'ar', group: 'asset', role: 'receivable', currency: 'USD' })];
    expect(usdNotRevaluedWarning({ to: '2026-08-31', accounts: receivable, figures: [fig('ar', { foreign: '500' })], revaluedInMonth: false })).toBeNull();
  });

  it('a negative USD balance still counts, and a header account never does', () => {
    expect(usdNotRevaluedWarning({ to: '2026-09-30', accounts, figures: [fig('usd', { foreign: '-20' })], revaluedInMonth: false })?.message).toBe('USD balances were not revalued in September 2026');
    const header = [acct({ id: 'h', group: 'asset', isBank: true, currency: 'USD', isHeader: true })];
    expect(usdNotRevaluedWarning({ to: '2026-09-30', accounts: header, figures: [fig('h', { foreign: '10' })], revaluedInMonth: false })).toBeNull();
  });

  it('the golden chart at 31 Aug 2026: USD 1,000.00 held, revalued in August, so no warning; unrevalued it would warn for August 2026', () => {
    const figures = goldenFigures(GOLDEN_WINDOWS.julAug);
    expect(usdNotRevaluedWarning({ to: '2026-08-31', accounts: GOLDEN_ACCOUNTS, figures, revaluedInMonth: true })).toBeNull();
    expect(usdNotRevaluedWarning({ to: '2026-08-31', accounts: GOLDEN_ACCOUNTS, figures, revaluedInMonth: false })?.message).toBe('USD balances were not revalued in August 2026');
  });
});
