import { describe, expect, it } from 'vitest';
import { money } from '../../common/money';
import { buildBalanceSheet, retainedEarningsCarrier, yearProfits } from './balance-sheet';
import { figuresFromLines, lineFactsFromEntries, type EntryStatus } from './figures-from-lines.testkit';
import {
  GOLDEN_ACCOUNTS,
  GOLDEN_ACCOUNTS_WITH_OCI,
  GOLDEN_COMPARE_BALANCE_SHEET_AT_30_JUN,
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
  type ExpectedBalanceSheet,
} from './golden-fixtures';
import { acct, fig, goldenFigures, lineOf, pairs, posting, sectionNamed, withAccount } from './statement-test-helpers.testkit';
import { windowOf } from './statement-types';

const totalsAsStrings = (bs: ReturnType<typeof buildBalanceSheet>) => ({
  assets: money(bs.totals.assets),
  liabilities: money(bs.totals.liabilities),
  equity: money(bs.totals.equity),
  liabilitiesAndEquity: money(bs.totals.liabilitiesAndEquity),
  cash: money(bs.totals.cash),
  priorYearProfit: money(bs.totals.priorYearProfit),
  currentYearProfit: money(bs.totals.currentYearProfit),
});

function expectBalanceSheet(bs: ReturnType<typeof buildBalanceSheet>, expected: Pick<ExpectedBalanceSheet, 'assets' | 'liabilities' | 'equity'> & { totals: Partial<ExpectedBalanceSheet['totals']> }) {
  expect(bs.sections.map((s) => s.title)).toEqual(['Assets', 'Liabilities', 'Equity']);
  expect(pairs(sectionNamed(bs.sections, 'Assets'))).toEqual(expected.assets);
  expect(pairs(sectionNamed(bs.sections, 'Liabilities'))).toEqual(expected.liabilities);
  expect(pairs(sectionNamed(bs.sections, 'Equity'))).toEqual(expected.equity);
  expect(totalsAsStrings(bs)).toMatchObject(expected.totals);
}

describe('balance sheet: the golden set, 1 Jul to 31 Aug 2026 (design 4.4)', () => {
  it('fixture F1 (typed from the design) gives the figures of the design', () => {
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug);
    expectBalanceSheet(bs, GOLDEN_JUL_AUG.balanceSheet);
  });

  it('the figures worked out from the 17 entries give the same statement', () => {
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug), GOLDEN_WINDOWS.julAug);
    expectBalanceSheet(bs, GOLDEN_JUL_AUG.balanceSheet);
  });

  it('the headline numbers: assets 2,468,500.00 = liabilities 510,000.00 + equity 1,958,500.00', () => {
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug);
    expect(money(bs.totals.assets)).toBe('2468500.00');
    expect(money(bs.totals.liabilities)).toBe('510000.00');
    expect(money(bs.totals.equity)).toBe('1958500.00');
    expect(bs.totals.assets.equals(bs.totals.liabilitiesAndEquity)).toBe(true);
  });

  it('retained earnings carries the prior-year profit: 300,000.00 plus 100,000.00', () => {
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug);
    const line = lineOf(sectionNamed(bs.sections, 'Equity'), 'Retained earnings (incl. prior-year profit)');
    expect(money(line.amount!)).toBe('400000.00');
    expect(line.accountId).toBe('acc-3300');
    expect(money(bs.totals.priorYearProfit)).toBe('100000.00');
  });

  it('the profit of the current finance year is the last line before the totals, with the note "From 1 Jul 2026"', () => {
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug);
    const equity = sectionNamed(bs.sections, 'Equity').lines;
    const profit = equity.find((l) => l.key === 'eq:current-profit')!;
    expect(profit).toMatchObject({ label: 'Profit for the current year', note: 'From 1 Jul 2026' });
    expect(money(profit.amount!)).toBe('408500.00');
    expect(equity.map((l) => l.key).slice(-3)).toEqual(['eq:current-profit', 'total:equity', 'total:le']);
  });

  it('the USD bank line carries the USD balance as a note; the PKR bank line carries none', () => {
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug);
    const assets = sectionNamed(bs.sections, 'Assets');
    expect(lineOf(assets, 'Bank: USD account (development)').note).toBe('USD 1,000.00');
    expect(lineOf(assets, 'Bank: PKR current account (development)').note).toBeUndefined();
  });

  it('every account line links to its account and shows its code', () => {
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug);
    const line = lineOf(sectionNamed(bs.sections, 'Assets'), 'Accounts receivable');
    expect(line).toMatchObject({ key: 'acc:acc-1200', accountId: 'acc-1200', code: '1200', depth: 0 });
  });

  it('totals are flagged as totals and use the keys the screen expects', () => {
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug);
    const keys = bs.sections.flatMap((s) => s.lines.filter((l) => l.isTotal).map((l) => l.key));
    expect(keys).toEqual(['total:assets', 'total:liabilities', 'total:equity', 'total:le']);
  });

  it('cash and bank is 1,876,000.00 (1100 and 1110) and booked equity is 1,450,000.00', () => {
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenF1Figures(), GOLDEN_WINDOWS.julAug);
    expect(money(bs.totals.cash)).toBe('1876000.00');
    expect(money(bs.totals.bookedEquity)).toBe('1450000.00');
  });
});

describe('balance sheet: other windows of the golden set', () => {
  it('July alone: assets 2,383,000.00, liabilities 570,000.00, equity 1,813,000.00', () => {
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.july), GOLDEN_WINDOWS.july);
    expectBalanceSheet(bs, GOLDEN_JULY.balanceSheet);
  });

  it('at 30 Jun 2026 (the compare date) the profit of the old finance year is current-year profit, not retained earnings', () => {
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.previousOfJulAug), GOLDEN_WINDOWS.previousOfJulAug);
    const c = GOLDEN_COMPARE_BALANCE_SHEET_AT_30_JUN;
    expect(pairs(sectionNamed(bs.sections, 'Assets'))).toEqual(c.assets);
    expect(pairs(sectionNamed(bs.sections, 'Liabilities'))).toEqual(c.liabilities);
    expect(pairs(sectionNamed(bs.sections, 'Equity'))).toEqual(c.equity);
    expect(money(bs.totals.priorYearProfit)).toBe('0.00');
    expect(lineOf(sectionNamed(bs.sections, 'Equity'), 'Profit for the current year').note).toBe('From 1 Jul 2025');
  });

  it('the mark-final dataset: no retained-earnings line while it is zero, equity 540,000.00', () => {
    const w = GOLDEN_WINDOWS.septOct;
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenFigures(w, [], GOLDEN_ACCOUNTS, MARK_FINAL_ENTRIES), w);
    expectBalanceSheet(bs, GOLDEN_MARK_FINAL.balanceSheet);
  });

  it('the reversal of G6 (posted 2026-07-16): payables are zero and left out, equity 1,873,000.00, assets unchanged', () => {
    const w = GOLDEN_WINDOWS.july;
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenFigures(w, [GOLDEN_G6_REVERSAL]), w);
    const liabilities = sectionNamed(bs.sections, 'Liabilities');
    expect(liabilities.lines.map((l) => l.label)).toEqual(['Income tax payable', 'Loans', 'Total liabilities']);
    expect(money(bs.totals.liabilities)).toBe(GOLDEN_REVERSAL_JULY.liabilities);
    expect(money(bs.totals.equity)).toBe(GOLDEN_REVERSAL_JULY.equity);
    expect(money(bs.totals.assets)).toBe(GOLDEN_REVERSAL_JULY.assets);
    expect(money(bs.totals.currentYearProfit)).toBe(GOLDEN_REVERSAL_JULY.netProfit);
  });

  it('OCI add-on (G17): assets 2,488,500.00 with fixed assets 470,000.00, equity 1,978,500.00 with the reserve line', () => {
    const w = GOLDEN_WINDOWS.julAug;
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS_WITH_OCI, goldenFigures(w, [GOLDEN_OCI_ENTRY], GOLDEN_ACCOUNTS_WITH_OCI), w);
    const a = GOLDEN_OCI_ADDON.balanceSheet;
    expect(money(bs.totals.assets)).toBe(a.assets);
    expect(money(lineOf(sectionNamed(bs.sections, 'Assets'), 'Computers and equipment').amount!)).toBe(a.fixedAssets);
    expect(money(bs.totals.equity)).toBe(a.equity);
    expect(money(lineOf(sectionNamed(bs.sections, 'Equity'), a.ociLine[0]).amount!)).toBe(a.ociLine[1]);
    expect(bs.totals.assets.equals(bs.totals.liabilitiesAndEquity)).toBe(true);
  });
});

describe('balance sheet: draft, pending and rejected entries never count', () => {
  const baseline = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug), GOLDEN_WINDOWS.julAug);

  for (const status of ['draft', 'pending_approval', 'rejected'] as EntryStatus[]) {
    it(`an entry that is ${status} leaves every line and total as it was`, () => {
      const lines = [...lineFactsFromEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS), ...lineFactsFromEntries([GOLDEN_UNPOSTED_ENTRY], GOLDEN_ACCOUNTS, status)];
      const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, figuresFromLines(lines, GOLDEN_WINDOWS.julAug), GOLDEN_WINDOWS.julAug);
      expect(bs.sections.map((s) => pairs(s))).toEqual(baseline.sections.map((s) => pairs(s)));
      expect(totalsAsStrings(bs)).toEqual(totalsAsStrings(baseline));
    });
  }

  it('the same entry once posted does change the sheet (cash 9,999.00 lower, profit 9,999.00 lower)', () => {
    const w = GOLDEN_WINDOWS.julAug;
    const bs = buildBalanceSheet(GOLDEN_ACCOUNTS, goldenFigures(w, [GOLDEN_UNPOSTED_ENTRY]), w);
    expect(money(bs.totals.cash)).toBe('1866001.00');
    expect(money(bs.totals.currentYearProfit)).toBe('398501.00');
    expect(bs.totals.assets.equals(bs.totals.liabilitiesAndEquity)).toBe(true);
  });
});

describe('balance sheet: a bad chart still shows every balance', () => {
  it('an account with no role is still listed in its group and the sheet still balances', () => {
    const accounts = withAccount(GOLDEN_ACCOUNTS, '2500', { role: null });
    const bs = buildBalanceSheet(accounts, goldenFigures(GOLDEN_WINDOWS.julAug, [], accounts), GOLDEN_WINDOWS.julAug);
    expect(pairs(sectionNamed(bs.sections, 'Liabilities'))).toEqual(GOLDEN_JUL_AUG.balanceSheet.liabilities);
    expect(bs.totals.assets.equals(bs.totals.liabilitiesAndEquity)).toBe(true);
  });

  it('a bank account with no role still counts as cash and bank', () => {
    const accounts = withAccount(withAccount(GOLDEN_ACCOUNTS, '1100', { role: null }), '1110', { role: null });
    const bs = buildBalanceSheet(accounts, goldenFigures(GOLDEN_WINDOWS.julAug, [], accounts), GOLDEN_WINDOWS.julAug);
    expect(money(bs.totals.cash)).toBe('1876000.00');
  });

  it('cash and bank also counts an account with role cash that has no bank flag (petty cash), and nothing else', () => {
    const accounts = [
      acct({ id: 'petty', group: 'asset', role: 'cash' }),
      acct({ id: 'bank', group: 'asset', role: null, isBank: true }),
      acct({ id: 'recv', group: 'asset', role: 'receivable' }),
      acct({ id: 'unmapped', group: 'asset' }),
    ];
    const bs = buildBalanceSheet(accounts, [fig('petty', { uptoTo: '10' }), fig('bank', { uptoTo: '20' }), fig('recv', { uptoTo: '300' }), fig('unmapped', { uptoTo: '4000' })], windowOf('2026-07-01', '2026-07-31', 7));
    expect(money(bs.totals.cash)).toBe('30.00');
    expect(money(bs.totals.assets)).toBe('4330.00');
  });
});

describe('balance sheet: the finance year boundary (beforeFy against fyToDate)', () => {
  const accounts = [
    acct({ id: 'bank', code: '1', group: 'asset', role: 'cash', isBank: true, name: 'Bank' }),
    acct({ id: 'cap', code: '2', group: 'equity', role: 'share_capital', name: 'Capital' }),
    acct({ id: 're', code: '3', group: 'equity', role: 'retained_earnings', name: 'Retained' }),
    acct({ id: 'rev', code: '4', group: 'income', role: 'revenue', name: 'Revenue' }),
    acct({ id: 'exp', code: '5', group: 'expense', role: 'expense', name: 'Costs' }),
  ];
  const ledger = [
    ...posting('e0', '2025-06-01', 'bank', 'cap', 500),
    ...posting('e1', '2025-12-31', 'bank', 'rev', 100),
    ...posting('e2', '2026-01-01', 'bank', 'rev', 40),
    ...posting('e3', '2026-01-01', 'exp', 'bank', 10),
  ];

  it('start month 1 (calendar year): 100 earned on 31 Dec is prior-year profit, 30 earned from 1 Jan is current-year profit', () => {
    const w = windowOf('2026-01-01', '2026-01-31', 1);
    const bs = buildBalanceSheet(accounts, figuresFromLines(ledger, w), w);
    expect(money(bs.totals.priorYearProfit)).toBe('100.00');
    expect(money(bs.totals.currentYearProfit)).toBe('30.00');
    const equity = sectionNamed(bs.sections, 'Equity');
    expect(pairs(equity)).toEqual([
      ['Capital', '500.00'],
      ['Retained earnings (incl. prior-year profit)', '100.00'],
      ['Profit for the current year', '30.00'],
      ['Total equity', '630.00'],
      ['Total liabilities and equity', '630.00'],
    ]);
    expect(lineOf(equity, 'Profit for the current year').note).toBe('From 1 Jan 2026');
    expect(money(bs.totals.assets)).toBe('630.00');
  });

  it('start month 7 (July): all of it falls in the finance year that began on 1 Jul 2025, so the prior-year profit is zero', () => {
    const w = windowOf('2026-01-01', '2026-01-31', 7);
    const bs = buildBalanceSheet(accounts, figuresFromLines(ledger, w), w);
    expect(money(bs.totals.priorYearProfit)).toBe('0.00');
    expect(money(bs.totals.currentYearProfit)).toBe('130.00');
    expect(money(bs.totals.equity)).toBe('630.00');
    expect(lineOf(sectionNamed(bs.sections, 'Equity'), 'Profit for the current year').note).toBe('From 1 Jul 2025');
  });

  it('the same ledger at 31 Dec 2025 has the new year not started: 100 is still current-year profit', () => {
    const w = windowOf('2025-12-01', '2025-12-31', 1);
    const bs = buildBalanceSheet(accounts, figuresFromLines(ledger, w), w);
    expect(money(bs.totals.priorYearProfit)).toBe('0.00');
    expect(money(bs.totals.currentYearProfit)).toBe('100.00');
  });

  it('yearProfits gives the same two numbers as the totals', () => {
    const w = windowOf('2026-01-01', '2026-01-31', 1);
    const figures = figuresFromLines(ledger, w);
    const { prior, current } = yearProfits(accounts, figures);
    expect([money(prior), money(current)]).toEqual(['100.00', '30.00']);
  });
});

describe('balance sheet: who carries the prior-year profit', () => {
  const w = windowOf('2026-07-01', '2026-07-31', 7);
  const base = [acct({ id: 'bank', code: '1', group: 'asset', role: 'cash', isBank: true, name: 'Bank' }), acct({ id: 'rev', code: '9', group: 'income', role: 'revenue' })];
  const ledger = [...posting('e1', '2026-06-10', 'bank', 'rev', 70)];

  it('with no retained-earnings account the profit gets its own line "Retained earnings (prior-year profit)"', () => {
    const accounts = [...base, acct({ id: 'cap', code: '2', group: 'equity', role: 'share_capital', name: 'Capital' })];
    const bs = buildBalanceSheet(accounts, figuresFromLines(ledger, w), w);
    const equity = sectionNamed(bs.sections, 'Equity');
    expect(equity.lines.map((l) => l.key)).toEqual(['eq:prior-profit', 'eq:current-profit', 'total:equity', 'total:le']);
    expect(pairs(equity)[0]).toEqual(['Retained earnings (prior-year profit)', '70.00']);
    expect(money(bs.totals.equity)).toBe('70.00');
    expect(bs.totals.assets.equals(bs.totals.liabilitiesAndEquity)).toBe(true);
  });

  it('with no retained-earnings account and no prior-year profit that extra line is not added', () => {
    const bs = buildBalanceSheet(base, [], w);
    expect(sectionNamed(bs.sections, 'Equity').lines.map((l) => l.key)).toEqual(['eq:current-profit', 'total:equity', 'total:le']);
  });

  it('the lowest code with role retained_earnings carries it, whatever the order of the list; the other keeps its own name', () => {
    const accounts = [
      ...base,
      acct({ id: 're2', code: '3500', group: 'equity', role: 'retained_earnings', name: 'Older profits' }),
      acct({ id: 're1', code: '3300', group: 'equity', role: 'retained_earnings', name: 'Retained earnings' }),
    ];
    expect(retainedEarningsCarrier(accounts)?.id).toBe('re1');
    const figures = [...figuresFromLines(ledger, w), fig('re1', { uptoTo: '-10' }), fig('re2', { uptoTo: '-5' })];
    const equity = sectionNamed(buildBalanceSheet(accounts, figures, w).sections, 'Equity');
    expect(pairs(equity).slice(0, 2)).toEqual([
      ['Retained earnings (incl. prior-year profit)', '80.00'],
      ['Older profits', '5.00'],
    ]);
  });

  it('a header or a non-retained account is never the carrier', () => {
    expect(retainedEarningsCarrier([acct({ id: 'h', group: 'equity', role: 'retained_earnings', isHeader: true }), acct({ id: 'x', group: 'equity', role: 'other_equity' })])).toBeUndefined();
    expect(retainedEarningsCarrier([])).toBeUndefined();
  });

  it('the carrier line is shown even when its own balance is zero (it carries the prior-year profit)', () => {
    const accounts = [...base, acct({ id: 're', code: '3', group: 'equity', role: 'retained_earnings', name: 'Retained earnings' })];
    const equity = sectionNamed(buildBalanceSheet(accounts, figuresFromLines(ledger, w), w).sections, 'Equity');
    expect(pairs(equity)[0]).toEqual(['Retained earnings (incl. prior-year profit)', '70.00']);
  });

  it('a prior-year LOSS is negative and the sheet still balances', () => {
    const accounts = [...base, acct({ id: 're', code: '3', group: 'equity', role: 'retained_earnings', name: 'Retained earnings' })];
    const lossLedger = posting('e1', '2026-06-10', 'rev', 'bank', 40); // revenue account debited: a loss of 40
    const bs = buildBalanceSheet(accounts, figuresFromLines(lossLedger, w), w);
    expect(money(bs.totals.priorYearProfit)).toBe('-40.00');
    expect(pairs(sectionNamed(bs.sections, 'Equity'))[0]).toEqual(['Retained earnings (incl. prior-year profit)', '-40.00']);
    expect(bs.totals.assets.equals(bs.totals.liabilitiesAndEquity)).toBe(true);
  });
});

describe('balance sheet: zero lines, signs and an empty ledger', () => {
  const w = windowOf('2026-07-01', '2026-07-31', 7);

  it('an account with a zero balance is left out; the totals stay, at 0.00', () => {
    const accounts = [acct({ id: 'a', group: 'asset', role: 'other_asset' }), acct({ id: 'l', group: 'liability', role: 'payable' })];
    const bs = buildBalanceSheet(accounts, [fig('a', {}), fig('l', {})], w);
    expect(pairs(sectionNamed(bs.sections, 'Assets'))).toEqual([['Total assets', '0.00']]);
    expect(pairs(sectionNamed(bs.sections, 'Liabilities'))).toEqual([['Total liabilities', '0.00']]);
    expect(pairs(sectionNamed(bs.sections, 'Equity'))).toEqual([
      ['Profit for the current year', '0.00'],
      ['Total equity', '0.00'],
      ['Total liabilities and equity', '0.00'],
    ]);
  });

  it('an empty chart gives the three sections with their totals and no -0.00 anywhere', () => {
    const bs = buildBalanceSheet([], [], w);
    for (const s of bs.sections) for (const l of s.lines) expect(money(l.amount!), l.label).not.toMatch(/^-/);
  });

  it('a figure for an account that is not in the chart is ignored', () => {
    const bs = buildBalanceSheet([acct({ id: 'a', group: 'asset' })], [fig('a', { uptoTo: '5' }), fig('ghost', { uptoTo: '999' })], w);
    expect(money(bs.totals.assets)).toBe('5.00');
  });

  it('assets and expenses are debit-positive; liabilities, equity and income credit-positive; contra accounts show negative', () => {
    const accounts = [
      acct({ id: 'a', code: '1', group: 'asset', role: 'other_asset', name: 'Asset' }),
      acct({ id: 'dep', code: '2', group: 'asset', role: 'accumulated_depreciation', name: 'Depreciation' }),
      acct({ id: 'l', code: '3', group: 'liability', role: 'payable', name: 'Payable' }),
      acct({ id: 'dv', code: '4', group: 'equity', role: 'dividends', name: 'Dividends' }),
    ];
    const bs = buildBalanceSheet(accounts, [fig('a', { uptoTo: '100' }), fig('dep', { uptoTo: '-10' }), fig('l', { uptoTo: '-30' }), fig('dv', { uptoTo: '20' })], w);
    expect(pairs(sectionNamed(bs.sections, 'Assets'))).toEqual([['Asset', '100.00'], ['Depreciation', '-10.00'], ['Total assets', '90.00']]);
    expect(pairs(sectionNamed(bs.sections, 'Liabilities'))).toEqual([['Payable', '30.00'], ['Total liabilities', '30.00']]);
    expect(pairs(sectionNamed(bs.sections, 'Equity'))[0]).toEqual(['Dividends', '-20.00']);
  });

  it('lines are ordered by code, numbers as numbers', () => {
    const accounts = ['1000', '999', '1100'].map((code) => acct({ id: `a${code}`, code, group: 'asset', role: 'other_asset', name: `A${code}` }));
    const bs = buildBalanceSheet(accounts, accounts.map((a) => fig(a.id, { uptoTo: '1' })), w);
    expect(sectionNamed(bs.sections, 'Assets').lines.map((l) => l.label).slice(0, 3)).toEqual(['A999', 'A1000', 'A1100']);
  });

  it('a USD account line has the note only when it has a foreign balance; a liability note is positive', () => {
    const accounts = [
      acct({ id: 'u', code: '1', group: 'asset', role: 'other_asset', currency: 'USD', name: 'USD asset' }),
      acct({ id: 'p', code: '2', group: 'liability', role: 'payable', currency: 'USD', name: 'USD payable' }),
      acct({ id: 'n', code: '3', group: 'asset', role: 'other_asset', currency: 'USD', name: 'USD no foreign' }),
    ];
    const bs = buildBalanceSheet(accounts, [fig('u', { uptoTo: '2810', foreign: '10' }), fig('p', { uptoTo: '-562000', foreign: '-2000' }), fig('n', { uptoTo: '5' })], w);
    expect(lineOf(sectionNamed(bs.sections, 'Assets'), 'USD asset').note).toBe('USD 10.00');
    expect(lineOf(sectionNamed(bs.sections, 'Liabilities'), 'USD payable').note).toBe('USD 2,000.00');
    expect(lineOf(sectionNamed(bs.sections, 'Assets'), 'USD no foreign').note).toBeUndefined();
  });
});

describe('balance sheet: header accounts (a heading, indented children and a subtotal)', () => {
  const w = windowOf('2026-07-01', '2026-07-31', 7);
  const chart = [
    acct({ id: 'cur', code: '1000', group: 'asset', name: 'Current assets', isHeader: true }),
    acct({ id: 'bank', code: '1100', group: 'asset', role: 'cash', isBank: true, name: 'Bank', parentId: 'cur' }),
    acct({ id: 'recv', code: '1200', group: 'asset', role: 'receivable', name: 'Receivables', parentId: 'cur' }),
    acct({ id: 'zero', code: '1300', group: 'asset', role: 'other_asset', name: 'Nothing here', parentId: 'cur' }),
    acct({ id: 'fixed', code: '1500', group: 'asset', role: 'fixed_asset', name: 'Equipment' }),
    acct({ id: 'emptyhdr', code: '1900', group: 'asset', name: 'Empty header', isHeader: true }),
    acct({ id: 'emptykid', code: '1910', group: 'asset', role: 'other_asset', name: 'Empty kid', parentId: 'emptyhdr' }),
  ];
  const figures = [fig('bank', { uptoTo: '100' }), fig('recv', { uptoTo: '50' }), fig('zero', {}), fig('fixed', { uptoTo: '200' }), fig('emptykid', {})];

  it('prints the heading (no amount), the non-zero children one level in, then "Total <name>"', () => {
    const assets = sectionNamed(buildBalanceSheet(chart, figures, w).sections, 'Assets');
    expect(assets.lines.map((l) => [l.label, l.depth, l.amount === null ? null : money(l.amount)])).toEqual([
      ['Current assets', 0, null],
      ['Bank', 1, '100.00'],
      ['Receivables', 1, '50.00'],
      ['Total Current assets', 0, '150.00'],
      ['Equipment', 0, '200.00'],
      ['Total assets', 0, '350.00'],
    ]);
    expect(assets.lines[0]).toMatchObject({ isHeading: true, key: 'hdr:cur' });
    expect(assets.lines[3]).toMatchObject({ isSubtotal: true, key: 'sub:cur' });
  });

  it('a header whose children are all zero is left out, and the total counts leaves only', () => {
    const bs = buildBalanceSheet(chart, figures, w);
    expect(sectionNamed(bs.sections, 'Assets').lines.some((l) => l.label === 'Empty header')).toBe(false);
    expect(money(bs.totals.assets)).toBe('350.00');
  });

  it('headers can nest', () => {
    const nested = [
      acct({ id: 'h1', code: '1000', group: 'asset', name: 'Assets', isHeader: true }),
      acct({ id: 'h2', code: '1100', group: 'asset', name: 'Cash group', isHeader: true, parentId: 'h1' }),
      acct({ id: 'c', code: '1110', group: 'asset', role: 'cash', isBank: true, name: 'Cash', parentId: 'h2' }),
    ];
    const assets = sectionNamed(buildBalanceSheet(nested, [fig('c', { uptoTo: '7' })], w).sections, 'Assets');
    expect(assets.lines.map((l) => [l.label, l.depth])).toEqual([
      ['Assets', 0],
      ['Cash group', 1],
      ['Cash', 2],
      ['Total Cash group', 1],
      ['Total Assets', 0],
      ['Total assets', 0],
    ]);
  });

  it('an account whose parent is missing, or is in another group, is shown as a top-level line', () => {
    const odd = [acct({ id: 'x', code: '1', group: 'asset', role: 'other_asset', name: 'Orphan', parentId: 'nobody' }), acct({ id: 'y', code: '2', group: 'asset', role: 'other_asset', name: 'Wrong group', parentId: 'liab' }), acct({ id: 'liab', code: '3', group: 'liability', name: 'Header L', isHeader: true })];
    const assets = sectionNamed(buildBalanceSheet(odd, [fig('x', { uptoTo: '1' }), fig('y', { uptoTo: '2' })], w).sections, 'Assets');
    expect(pairs(assets)).toEqual([['Orphan', '1.00'], ['Wrong group', '2.00'], ['Total assets', '3.00']]);
  });

  it('accounts that name each other as parent do not loop and no balance is lost', () => {
    const loop = [acct({ id: 'p', code: '1', group: 'asset', role: 'other_asset', name: 'P', parentId: 'q' }), acct({ id: 'q', code: '2', group: 'asset', role: 'other_asset', name: 'Q', parentId: 'p' })];
    const bs = buildBalanceSheet(loop, [fig('p', { uptoTo: '3' }), fig('q', { uptoTo: '4' })], w);
    expect(money(bs.totals.assets)).toBe('7.00');
    expect(pairs(sectionNamed(bs.sections, 'Assets'))).toEqual([['P', '3.00'], ['Q', '4.00'], ['Total assets', '7.00']]);
  });
});
