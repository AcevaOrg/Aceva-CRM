import { describe, expect, it } from 'vitest';
import { money } from '../../common/money';
import { buildTrialBalance, type TrialBalance } from './trial-balance';
import { figuresFromLines, lineFactsFromEntries, type EntryStatus } from './figures-from-lines.testkit';
import {
  GOLDEN_ACCOUNTS,
  GOLDEN_ENTRIES,
  GOLDEN_JUL_AUG,
  GOLDEN_JULY,
  GOLDEN_MARK_FINAL,
  GOLDEN_UNPOSTED_ENTRY,
  GOLDEN_WINDOWS,
  MARK_FINAL_ENTRIES,
  goldenF1Figures,
  type ExpectedTrialBalance,
} from './golden-fixtures';
import { acct, fig, goldenFigures } from './statement-test-helpers.testkit';

const rowsAsStrings = (tb: TrialBalance) => tb.rows.map((r) => [r.code, r.debit === null ? null : money(r.debit), r.credit === null ? null : money(r.credit)]);

function expectTrialBalance(tb: TrialBalance, expected: ExpectedTrialBalance) {
  expect(rowsAsStrings(tb)).toEqual(expected.rows);
  expect(money(tb.totalDebit)).toBe(expected.totalDebit);
  expect(money(tb.totalCredit)).toBe(expected.totalCredit);
}

describe('trial balance as at 31 Aug 2026 (design 4.9)', () => {
  it('fixture F1: sixteen rows, debits and credits both 2,798,500.00', () => {
    const tb = buildTrialBalance(GOLDEN_ACCOUNTS, goldenF1Figures());
    expectTrialBalance(tb, GOLDEN_JUL_AUG.trialBalance);
    expect(tb.rows).toHaveLength(16);
  });

  it('the figures worked out from the entries give the same trial balance', () => {
    expectTrialBalance(buildTrialBalance(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug)), GOLDEN_JUL_AUG.trialBalance);
  });

  it('as at 31 Jul 2026: both sides 2,658,000.00', () => {
    expectTrialBalance(buildTrialBalance(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.july)), GOLDEN_JULY.trialBalance);
  });

  it('the mark-final dataset: both sides 660,000.00', () => {
    const w = GOLDEN_WINDOWS.septOct;
    expectTrialBalance(buildTrialBalance(GOLDEN_ACCOUNTS, goldenFigures(w, [], GOLDEN_ACCOUNTS, MARK_FINAL_ENTRIES)), GOLDEN_MARK_FINAL.trialBalance);
  });

  it('it is the sum of the ledger from the beginning: the 2026-06 entries are in, profit and loss accounts are not reset', () => {
    const tb = buildTrialBalance(GOLDEN_ACCOUNTS, goldenF1Figures());
    expect(tb.rows.find((r) => r.code === '4100')?.credit?.toFixed(2)).toBe('778000.00'); // 100,000 of the old finance year included
  });

  it('a row has the account id, code and name', () => {
    const tb = buildTrialBalance(GOLDEN_ACCOUNTS, goldenF1Figures());
    expect(tb.rows[0]).toMatchObject({ accountId: 'acc-1100', code: '1100', name: 'Bank: PKR current account (development)' });
  });

  it('accounts with a zero balance (2100 and 2200) have no row', () => {
    const codes = buildTrialBalance(GOLDEN_ACCOUNTS, goldenF1Figures()).rows.map((r) => r.code);
    expect(codes).not.toContain('2100');
    expect(codes).not.toContain('2200');
  });
});

describe('trial balance: draft, pending and rejected entries never count', () => {
  const baseline = buildTrialBalance(GOLDEN_ACCOUNTS, goldenFigures(GOLDEN_WINDOWS.julAug));

  for (const status of ['draft', 'pending_approval', 'rejected'] as EntryStatus[]) {
    it(`an entry that is ${status} changes no row`, () => {
      const lines = [...lineFactsFromEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS), ...lineFactsFromEntries([GOLDEN_UNPOSTED_ENTRY], GOLDEN_ACCOUNTS, status)];
      const tb = buildTrialBalance(GOLDEN_ACCOUNTS, figuresFromLines(lines, GOLDEN_WINDOWS.julAug));
      expect(rowsAsStrings(tb)).toEqual(rowsAsStrings(baseline));
      expect(money(tb.totalDebit)).toBe(money(baseline.totalDebit));
    });
  }
});

describe('trial balance: rules', () => {
  it('a positive balance is a debit, a negative balance a credit (shown positive); each row has one side', () => {
    const accounts = [acct({ id: 'a', code: '1', group: 'asset' }), acct({ id: 'b', code: '2', group: 'liability' })];
    const tb = buildTrialBalance(accounts, [fig('a', { uptoTo: '12.50' }), fig('b', { uptoTo: '-12.50' })]);
    expect(rowsAsStrings(tb)).toEqual([['1', '12.50', null], ['2', null, '12.50']]);
    expect([money(tb.totalDebit), money(tb.totalCredit)]).toEqual(['12.50', '12.50']);
  });

  it('only uptoTo counts, not the movement of the period', () => {
    const accounts = [acct({ id: 'a', group: 'asset' })];
    expect(buildTrialBalance(accounts, [fig('a', { uptoTo: '5', inPeriod: '999', beforeFrom: '-999' })]).totalDebit.toFixed(2)).toBe('5.00');
  });

  it('rows are ordered by code, numbers as numbers', () => {
    const accounts = ['1000', '999', '1100'].map((code) => acct({ id: `a${code}`, code, group: 'asset' }));
    const tb = buildTrialBalance(accounts, accounts.map((a) => fig(a.id, { uptoTo: '1' })));
    expect(tb.rows.map((r) => r.code)).toEqual(['999', '1000', '1100']);
  });

  it('header accounts and unknown accounts have no row', () => {
    const accounts = [acct({ id: 'h', code: '1', group: 'asset', isHeader: true }), acct({ id: 'a', code: '2', group: 'asset' })];
    const tb = buildTrialBalance(accounts, [fig('h', { uptoTo: '50' }), fig('a', { uptoTo: '7' }), fig('ghost', { uptoTo: '99' })]);
    expect(rowsAsStrings(tb)).toEqual([['2', '7.00', null]]);
  });

  it('an empty ledger has no rows and zero totals', () => {
    const tb = buildTrialBalance(GOLDEN_ACCOUNTS, []);
    expect(tb.rows).toEqual([]);
    expect([money(tb.totalDebit), money(tb.totalCredit)]).toEqual(['0.00', '0.00']);
  });

  it('feeding figures that do not balance gives unequal totals (what check 6 catches)', () => {
    const accounts = [acct({ id: 'a', group: 'asset' })];
    const tb = buildTrialBalance(accounts, [fig('a', { uptoTo: '100' })]);
    expect(tb.totalDebit.equals(tb.totalCredit)).toBe(false);
  });
});
