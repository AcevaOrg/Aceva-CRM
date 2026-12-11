import { describe, expect, it } from 'vitest';
import { dec, ZERO } from '../../common/money';
import {
  byCode,
  emptyFigures,
  figuresOf,
  indexFigures,
  isNegligible,
  isProfitAndLoss,
  profitOf,
  windowOf,
  type AccountFigures,
  type AccountMeta,
} from './statement-types';

const account = (over: Partial<AccountMeta> & { id: string; group: AccountMeta['group'] }): AccountMeta => ({
  code: over.id,
  name: over.id,
  role: null,
  isOci: false,
  isBank: false,
  parentId: null,
  isHeader: false,
  currency: 'PKR',
  ...over,
});

const figures = (accountId: string, over: Partial<AccountFigures>): AccountFigures => ({ ...emptyFigures(accountId), ...over });

describe('windowOf', () => {
  it('takes the finance year start from the shared helper', () => {
    expect(windowOf('2026-07-01', '2026-08-31', 7)).toEqual({ from: '2026-07-01', to: '2026-08-31', fyStart: '2026-07-01', fyStartMonth: 7 });
    expect(windowOf('2026-05-01', '2026-06-30', 7).fyStart).toBe('2025-07-01');
    expect(windowOf('2026-01-01', '2026-03-31', 1).fyStart).toBe('2026-01-01');
    expect(windowOf('2027-03-01', '2027-03-31', 4).fyStart).toBe('2026-04-01');
  });

  it('refuses a bad day or start month', () => {
    expect(() => windowOf('2026-07-01', '2026-02-30', 7)).toThrow(RangeError);
    expect(() => windowOf('2026-07-01', '2026-08-31', 13)).toThrow(RangeError);
  });
});

describe('figures helpers', () => {
  it('emptyFigures is all zero with no foreign balance', () => {
    const f = emptyFigures('a');
    expect(f.accountId).toBe('a');
    for (const key of ['beforeFrom', 'inPeriod', 'uptoTo', 'beforeFy', 'fyToDate', 'fxOnCash'] as const) expect(f[key].isZero()).toBe(true);
    expect(f.foreign).toBeNull();
  });

  it('figuresOf finds an account or gives zeros for one with no posted line', () => {
    const index = indexFigures([figures('a', { uptoTo: dec('5.00') })]);
    expect(figuresOf(index, 'a').uptoTo.toFixed(2)).toBe('5.00');
    expect(figuresOf(index, 'missing').uptoTo.isZero()).toBe(true);
    expect(figuresOf(index, 'missing').accountId).toBe('missing');
  });

  it('isNegligible is true under half a paisa, both signs', () => {
    expect(isNegligible(ZERO)).toBe(true);
    expect(isNegligible(dec('0.004'))).toBe(true);
    expect(isNegligible(dec('-0.004'))).toBe(true);
    expect(isNegligible(dec('0.005'))).toBe(false);
    expect(isNegligible(dec('-0.01'))).toBe(false);
  });
});

describe('profit', () => {
  const accounts = [
    account({ id: 'rev', group: 'income' }),
    account({ id: 'exp', group: 'expense' }),
    account({ id: 'bank', group: 'asset' }),
    account({ id: 'cap', group: 'equity' }),
  ];
  const fig = [
    figures('rev', { inPeriod: dec('-1000.00'), beforeFy: dec('-300.00') }),
    figures('exp', { inPeriod: dec('400.00'), beforeFy: dec('100.00') }),
    figures('bank', { inPeriod: dec('600.00'), beforeFy: dec('200.00') }),
    figures('cap', { inPeriod: dec('-50.00') }),
  ];

  it('isProfitAndLoss is the income and expense groups', () => {
    expect(accounts.map(isProfitAndLoss)).toEqual([true, true, false, false]);
  });

  it('profitOf is minus the sum over income and expense accounts only', () => {
    expect(profitOf(accounts, fig, 'inPeriod').toFixed(2)).toBe('600.00');
    expect(profitOf(accounts, fig, 'beforeFy').toFixed(2)).toBe('200.00');
    expect(profitOf(accounts, fig, 'uptoTo').toFixed(2)).toBe('0.00');
  });

  it('a header account in the profit and loss groups is counted too (a posting on it must show)', () => {
    const withHeader = [...accounts, account({ id: 'hdr', group: 'income', isHeader: true })];
    expect(profitOf(withHeader, [...fig, figures('hdr', { inPeriod: dec('-70.00') })], 'inPeriod').toFixed(2)).toBe('670.00');
  });
});

describe('byCode', () => {
  it('sorts numbers as numbers', () => {
    const sorted = ['1000', '999', '1100', '200'].map((code) => ({ code })).sort(byCode).map((a) => a.code);
    expect(sorted).toEqual(['200', '999', '1000', '1100']);
  });
});
