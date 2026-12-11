import { describe, expect, it } from 'vitest';
import { money } from '../../common/money';
import { buildComprehensiveIncome, ociOfPeriod } from './comprehensive-income';
import { figuresFromLines, lineFactsFromEntries, type EntryStatus } from './figures-from-lines.testkit';
import {
  GOLDEN_ACCOUNTS,
  GOLDEN_ACCOUNTS_WITH_OCI,
  GOLDEN_ENTRIES,
  GOLDEN_JUL_AUG,
  GOLDEN_JULY,
  GOLDEN_MARK_FINAL,
  GOLDEN_OCI_ADDON,
  GOLDEN_OCI_ENTRY,
  GOLDEN_UNPOSTED_ENTRY,
  GOLDEN_WINDOWS,
  MARK_FINAL_ENTRIES,
  goldenF1Figures,
  type ExpectedComprehensive,
} from './golden-fixtures';
import { acct, fig, goldenFigures, lineOf, pairs, sectionNamed } from './statement-test-helpers.testkit';

const totalsAsStrings = (c: ReturnType<typeof buildComprehensiveIncome>) => ({ netProfit: money(c.totals.netProfit), oci: money(c.totals.oci), totalComprehensiveIncome: money(c.totals.totalComprehensiveIncome) });

function expectComprehensive(c: ReturnType<typeof buildComprehensiveIncome>, expected: ExpectedComprehensive) {
  expect(c.sections.map((s) => s.title)).toEqual(['Profit or loss', 'Other comprehensive income']);
  expect(pairs(sectionNamed(c.sections, 'Profit or loss'))).toEqual(expected.profitOrLoss);
  expect(pairs(sectionNamed(c.sections, 'Other comprehensive income'))).toEqual(expected.oci);
  expect(totalsAsStrings(c)).toEqual(expected.totals);
}

describe('comprehensive income: the golden set, 1 Jul to 31 Aug 2026 (design 4.8)', () => {
  it('fixture F1: revenue 678,000.00, expenses net of other income (269,500.00), net profit 408,500.00, OCI 0.00, total 408,500.00', () => {
    expectComprehensive(buildComprehensiveIncome(GOLDEN_ACCOUNTS, goldenF1Figures()), GOLDEN_JUL_AUG.comprehensive);
  });

  it('the figures worked out from the entries give the same statement', () => {
    expectComprehensive(buildComprehensiveIncome(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug)), GOLDEN_JUL_AUG.comprehensive);
  });

  it('with no OCI the line says why: exchange differences go to profit or loss', () => {
    const c = buildComprehensiveIncome(GOLDEN_ACCOUNTS, goldenF1Figures());
    const oci = lineOf(sectionNamed(c.sections, 'Other comprehensive income'), 'Items that will not be reclassified to profit or loss');
    expect(oci.note).toBe('None this period: exchange differences go to profit or loss');
    expect(oci.key).toBe('ci:oci');
  });

  it('the net profit line and the total line carry the screen keys and flags', () => {
    const c = buildComprehensiveIncome(GOLDEN_ACCOUNTS, goldenF1Figures());
    expect(sectionNamed(c.sections, 'Profit or loss').lines.map((l) => l.key)).toEqual(['ci:revenue', 'ci:costs', 'ci:profit']);
    expect(sectionNamed(c.sections, 'Profit or loss').lines[2].isSubtotal).toBe(true);
    expect(sectionNamed(c.sections, 'Other comprehensive income').lines[1]).toMatchObject({ key: 'ci:total', isTotal: true });
  });

  it('the two routes to the net profit agree on a balanced ledger', () => {
    const c = buildComprehensiveIncome(GOLDEN_ACCOUNTS, goldenF1Figures());
    expect(c.totals.netProfit.equals(c.totals.incomeStatementNetProfit)).toBe(true);
  });
});

describe('comprehensive income: other windows', () => {
  it('July alone: net profit 413,000.00', () => {
    expectComprehensive(buildComprehensiveIncome(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.july)), GOLDEN_JULY.comprehensive);
  });

  it('the mark-final dataset: net profit 40,000.00', () => {
    const w = GOLDEN_WINDOWS.septOct;
    expectComprehensive(buildComprehensiveIncome(GOLDEN_ACCOUNTS, goldenFigures(w, [], GOLDEN_ACCOUNTS, MARK_FINAL_ENTRIES)), GOLDEN_MARK_FINAL.comprehensive);
  });

  it('OCI add-on (G17): net profit 408,500.00 plus OCI 20,000.00 gives 428,500.00, and the note is gone', () => {
    const c = buildComprehensiveIncome(GOLDEN_ACCOUNTS_WITH_OCI, goldenFigures(GOLDEN_WINDOWS.julAug, [GOLDEN_OCI_ENTRY], GOLDEN_ACCOUNTS_WITH_OCI));
    const a = GOLDEN_OCI_ADDON.comprehensive;
    expect(totalsAsStrings(c)).toEqual({ netProfit: a.netProfit, oci: a.oci, totalComprehensiveIncome: a.totalComprehensiveIncome });
    const oci = lineOf(sectionNamed(c.sections, 'Other comprehensive income'), 'Items that will not be reclassified to profit or loss');
    expect(money(oci.amount!)).toBe('20000.00');
    expect(oci.note).toBeUndefined();
    expect(money(lineOf(sectionNamed(c.sections, 'Other comprehensive income'), 'Total comprehensive income').amount!)).toBe('428500.00');
  });

  it('OCI is the movement of OCI equity accounts only: an ordinary equity account (share capital) is not OCI', () => {
    expect(money(ociOfPeriod(GOLDEN_ACCOUNTS_WITH_OCI, goldenFigures(GOLDEN_WINDOWS.julAug, [GOLDEN_OCI_ENTRY], GOLDEN_ACCOUNTS_WITH_OCI)))).toBe('20000.00');
    expect(money(ociOfPeriod(GOLDEN_ACCOUNTS, goldenF1Figures()))).toBe('0.00');
  });

  it('an OCI reserve that goes DOWN is negative OCI, and the flag on a non-equity account is ignored', () => {
    const accounts = [acct({ id: 'r', group: 'equity', role: 'other_equity', isOci: true }), acct({ id: 'l', group: 'liability', role: 'loan', isOci: true })];
    expect(money(ociOfPeriod(accounts, [fig('r', { inPeriod: '15' }), fig('l', { inPeriod: '-400' })]))).toBe('-15.00');
  });

  it('a header account is not counted in OCI', () => {
    const accounts = [acct({ id: 'h', group: 'equity', isOci: true, isHeader: true })];
    expect(money(ociOfPeriod(accounts, [fig('h', { inPeriod: '-9' })]))).toBe('0.00');
  });
});

describe('comprehensive income: draft, pending and rejected entries never count', () => {
  const baseline = buildComprehensiveIncome(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug));

  for (const status of ['draft', 'pending_approval', 'rejected'] as EntryStatus[]) {
    it(`an entry that is ${status} changes nothing`, () => {
      const lines = [...lineFactsFromEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS), ...lineFactsFromEntries([GOLDEN_UNPOSTED_ENTRY], GOLDEN_ACCOUNTS, status)];
      const c = buildComprehensiveIncome(GOLDEN_ACCOUNTS, figuresFromLines(lines, GOLDEN_WINDOWS.julAug));
      expect(c.sections.map((s) => pairs(s))).toEqual(baseline.sections.map((s) => pairs(s)));
      expect(totalsAsStrings(c)).toEqual(totalsAsStrings(baseline));
    });
  }
});

describe('comprehensive income: the two routes to net profit (check 5 inputs)', () => {
  it('differ when a profit-and-loss account is in no income-statement section (a header with a posting)', () => {
    const accounts = [acct({ id: 'rev', group: 'income', role: 'revenue' }), acct({ id: 'hdr', group: 'income', isHeader: true })];
    const c = buildComprehensiveIncome(accounts, [fig('rev', { inPeriod: '-100' }), fig('hdr', { inPeriod: '-25' })]);
    expect(money(c.totals.netProfit)).toBe('125.00');
    expect(money(c.totals.incomeStatementNetProfit)).toBe('100.00');
  });

  it('a loss is negative in every line; revenue stays positive', () => {
    const accounts = [acct({ id: 'rev', group: 'income', role: 'revenue' }), acct({ id: 'exp', group: 'expense', role: 'expense' })];
    const c = buildComprehensiveIncome(accounts, [fig('rev', { inPeriod: '-100' }), fig('exp', { inPeriod: '160' })]);
    expect(pairs(sectionNamed(c.sections, 'Profit or loss'))).toEqual([['Revenue', '100.00'], ['Expenses net of other income', '-160.00'], ['Net profit for the period', '-60.00']]);
    expect(money(c.totals.totalComprehensiveIncome)).toBe('-60.00');
  });

  it('other income makes "Expenses net of other income" smaller, and it turns positive when income is larger', () => {
    const accounts = [acct({ id: 'rev', group: 'income', role: 'revenue' }), acct({ id: 'fx', group: 'income', role: 'fx' }), acct({ id: 'exp', group: 'expense', role: 'expense' })];
    const c = buildComprehensiveIncome(accounts, [fig('rev', { inPeriod: '-100' }), fig('fx', { inPeriod: '-30' }), fig('exp', { inPeriod: '10' })]);
    expect(pairs(sectionNamed(c.sections, 'Profit or loss'))[1]).toEqual(['Expenses net of other income', '20.00']);
    expect(money(c.totals.netProfit)).toBe('120.00');
  });
});
