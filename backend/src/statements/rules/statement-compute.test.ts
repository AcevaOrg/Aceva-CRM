import { describe, expect, it } from 'vitest';
import { FINANCIAL_STATEMENT_CHECK_LABELS, FINANCIAL_STATEMENT_TYPES, financialStatementSectionViewSchema, type FinancialStatementType } from '@aceva/contracts';
import { GOLDEN_ACCOUNTS, GOLDEN_BAD_CHART, GOLDEN_JULY, GOLDEN_JUL_AUG, GOLDEN_WINDOWS, type ExpectedSet } from './golden-fixtures';
import { computeStatementSet, contentOf, OWN_CHECK, ownCheckView, sectionsOf, viewSectionsOf, warningsOf } from './statement-compute';
import { contentHash } from './statement-hash';
import { goldenFigures, withAccount } from './statement-test-helpers.testkit';
import type { Window } from './statement-types';

const setOf = (window: Window, accounts = GOLDEN_ACCOUNTS) => computeStatementSet(accounts, goldenFigures(window, [], accounts), window);

describe.each([
  ['1 Jul to 31 Aug', GOLDEN_WINDOWS.julAug, GOLDEN_JUL_AUG],
  ['July alone', GOLDEN_WINDOWS.july, GOLDEN_JULY],
] as Array<[string, Window, ExpectedSet]>)('the statement set of %s', (_name, window, expected) => {
  const set = setOf(window);

  it('has the golden totals and all six checks passing', () => {
    expect(set.balanceSheet.totals.assets.toFixed(2)).toBe(expected.balanceSheet.totals.assets);
    expect(set.income.totals.netProfit.toFixed(2)).toBe(expected.income.totals.netProfit);
    expect(set.cashFlow.totals.end.toFixed(2)).toBe(expected.cashFlow.end);
    expect(set.equity.totals.end.toFixed(2)).toBe(expected.equity.end);
    expect(set.trialBalance.totalDebit.toFixed(2)).toBe(expected.trialBalance.totalDebit);
    expect(set.checkList).toHaveLength(6);
    expect(set.allChecksPass).toBe(true);
  });

  it.each(FINANCIAL_STATEMENT_TYPES)('%s carries exactly its own check, with the contract label', (type: FinancialStatementType) => {
    const content = contentOf(set, type);
    expect(content.checks).toHaveLength(1);
    expect(content.checks[0].label).toBe(FINANCIAL_STATEMENT_CHECK_LABELS[OWN_CHECK[type]]);
    expect(content.checks[0].pass).toBe(true);
    expect(content).toMatchObject({ type, from: window.from, to: window.to, financeYearStartMonth: 7 });
    for (const section of content.sections) expect(financialStatementSectionViewSchema.safeParse({ ...section, lines: section.lines.map((l) => ({ ...l, accountId: undefined })) }).success).toBe(true);
  });

  it('the content hash is the same when computed twice, and changes with the range', () => {
    const again = setOf(window);
    expect(contentHash(contentOf(again, 'balance-sheet'))).toBe(contentHash(contentOf(set, 'balance-sheet')));
    expect(contentHash(contentOf(set, 'balance-sheet'))).not.toBe(contentHash(contentOf(set, 'income')));
  });
});

describe('sections', () => {
  const set = setOf(GOLDEN_WINDOWS.julAug);

  it('picks the builder of each type', () => {
    expect(sectionsOf(set, 'balance-sheet')).toBe(set.balanceSheet.sections);
    expect(sectionsOf(set, 'income')).toBe(set.income.sections);
    expect(sectionsOf(set, 'cash-flow')).toBe(set.cashFlow.sections);
    expect(sectionsOf(set, 'equity')).toBe(set.equity.sections);
    expect(sectionsOf(set, 'comprehensive')).toBe(set.comprehensive.sections);
  });

  it('maps them to strings: the balance sheet total assets line is 2468500.00', () => {
    const lines = viewSectionsOf(set, 'balance-sheet').flatMap((s) => s.lines);
    expect(lines.find((l) => l.label === 'Total assets')?.amount).toBe('2468500.00');
  });
});

describe('a bad chart (the role of 2500 removed)', () => {
  const accounts = withAccount(GOLDEN_ACCOUNTS, GOLDEN_BAD_CHART.code, { role: null });
  const set = setOf(GOLDEN_WINDOWS.julAug, accounts);

  it('fails check 3 only, on the cash flow statement', () => {
    expect(set.allChecksPass).toBe(false);
    const cash = ownCheckView(set, 'cash-flow');
    expect(cash).toMatchObject({ pass: false, left: { amount: GOLDEN_BAD_CHART.check3.left }, right: { amount: GOLDEN_BAD_CHART.check3.right } });
    for (const type of FINANCIAL_STATEMENT_TYPES.filter((t) => t !== 'cash-flow')) expect([type, ownCheckView(set, type).pass]).toEqual([type, true]);
  });

  it('warns about the unmapped account on every statement', () => {
    for (const type of FINANCIAL_STATEMENT_TYPES) {
      expect(warningsOf(set, type, true).map((w) => [w.code, w.message])).toEqual([['unmapped_account', GOLDEN_BAD_CHART.warningMessage]]);
    }
  });
});

describe('warningsOf: usd_not_revalued', () => {
  const set = setOf(GOLDEN_WINDOWS.julAug);

  it('shows only on the balance sheet and the cash flow, and only when the month has no revaluation', () => {
    for (const type of FINANCIAL_STATEMENT_TYPES) {
      const without = warningsOf(set, type, false).map((w) => w.code);
      expect([type, without]).toEqual([type, type === 'balance-sheet' || type === 'cash-flow' ? ['usd_not_revalued'] : []]);
      expect(warningsOf(set, type, true)).toEqual([]);
    }
    expect(warningsOf(set, 'balance-sheet', false)[0].message).toBe('USD balances were not revalued in August 2026');
  });
});
