import { describe, expect, it } from 'vitest';
import { DEV_CHART } from '../../../prisma/seed-cycle3';
import { classOf, FX_GAIN_LOSS_SYSTEM_ROLE, isCash, isExpense, isOci, isOtherIncome, isRevenue, naturalSign, type AccountClass, type AccountGroup, type AccountLike } from './account-classes';

const GROUPS: AccountGroup[] = ['asset', 'liability', 'equity', 'income', 'expense'];

function account(over: Partial<AccountLike> & { group: AccountGroup }): AccountLike {
  return { code: '9999', isBank: false, isOci: false, systemRole: null, ...over };
}

/** The development chart exactly as seeded (prisma/seed-cycle3.ts DEV_CHART): none of its accounts carries the OCI flag. */
const CHART: AccountLike[] = DEV_CHART.map((a) => ({ code: a.code, group: a.group, isBank: a.isBank ?? false, isOci: false, systemRole: a.systemRole ?? null }));

const EXPECTED_CLASS: Record<string, AccountClass> = {
  '1100': 'cash',
  '1110': 'cash',
  '1200': 'other',
  '1300': 'other',
  '2100': 'other',
  '2200': 'other',
  '2300': 'other',
  '2400': 'other',
  '2500': 'other',
  '3100': 'other',
  '3200': 'other',
  '3300': 'other',
  '4100': 'revenue',
  '4900': 'other_income',
  '5100': 'expense',
  '5200': 'expense',
  '5300': 'expense',
};

const codesWhere = (test: (a: AccountLike) => boolean) => CHART.filter(test).map((a) => a.code);

describe('the development chart (prisma/seed-cycle3.ts)', () => {
  it('has the 17 accounts these tests expect', () => {
    expect(CHART.map((a) => a.code).sort()).toEqual(Object.keys(EXPECTED_CLASS).sort());
  });

  it('classOf gives the expected class to every account', () => {
    for (const a of CHART) expect(classOf(a), `${a.code}`).toBe(EXPECTED_CLASS[a.code]);
  });

  it('isCash: the two bank accounts', () => {
    expect(codesWhere(isCash)).toEqual(['1100', '1110']);
  });

  it('isRevenue: service income only (4100), not the exchange account', () => {
    expect(codesWhere(isRevenue)).toEqual(['4100']);
  });

  it('isOtherIncome: the exchange gain or loss account (4900)', () => {
    expect(codesWhere(isOtherIncome)).toEqual(['4900']);
  });

  it('isOci: none, so comprehensive income equals net profit until the accountant flags accounts', () => {
    expect(codesWhere(isOci)).toEqual([]);
  });

  it('isExpense: the three expense accounts', () => {
    expect(codesWhere(isExpense)).toEqual(['5100', '5200', '5300']);
  });

  it('receivables, payables, loans, capital and retained earnings are "other" (statement lines, not profit or cash)', () => {
    expect(codesWhere((a) => classOf(a) === 'other')).toEqual(['1200', '1300', '2100', '2200', '2300', '2400', '2500', '3100', '3200', '3300']);
  });

  it('every account is in exactly one class', () => {
    for (const a of CHART) {
      const flags = [isCash(a), isRevenue(a), isOtherIncome(a), isOci(a), isExpense(a)].filter(Boolean).length;
      expect(flags, a.code).toBe(classOf(a) === 'other' ? 0 : 1);
    }
  });
});

describe('classOf: the rules and their precedence', () => {
  it('a bank account is cash', () => {
    expect(classOf(account({ group: 'asset', isBank: true }))).toBe('cash');
    expect(classOf(account({ group: 'asset', isBank: false }))).toBe('other');
  });

  it('income is revenue, except the fx_gain_loss account, which is other income', () => {
    expect(classOf(account({ group: 'income' }))).toBe('revenue');
    expect(classOf(account({ group: 'income', systemRole: FX_GAIN_LOSS_SYSTEM_ROLE }))).toBe('other_income');
    expect(FX_GAIN_LOSS_SYSTEM_ROLE).toBe('fx_gain_loss');
  });

  it('income with no system role (NULL) is revenue: it is not dropped like a Prisma "not" filter would drop it', () => {
    expect(isRevenue(account({ group: 'income', systemRole: null }))).toBe(true);
    expect(isOtherIncome(account({ group: 'income', systemRole: null }))).toBe(false);
  });

  it('income with some other system role is revenue', () => {
    expect(classOf(account({ group: 'income', systemRole: 'something_else' }))).toBe('revenue');
  });

  it('expense is expense, whatever its system role', () => {
    expect(classOf(account({ group: 'expense' }))).toBe('expense');
    expect(classOf(account({ group: 'expense', systemRole: 'salary_expense' }))).toBe('expense');
    expect(classOf(account({ group: 'expense', systemRole: FX_GAIN_LOSS_SYSTEM_ROLE }))).toBe('expense');
  });

  it('an equity account with the OCI flag is oci; without the flag it is other', () => {
    expect(classOf(account({ group: 'equity', isOci: true }))).toBe('oci');
    expect(isOci(account({ group: 'equity', isOci: true }))).toBe(true);
    expect(classOf(account({ group: 'equity', isOci: false }))).toBe('other');
  });

  it('the OCI flag counts on equity accounts only (M10-D2): on any other group it is ignored', () => {
    expect(classOf(account({ group: 'income', isOci: true }))).toBe('revenue');
    expect(classOf(account({ group: 'income', isOci: true, systemRole: FX_GAIN_LOSS_SYSTEM_ROLE }))).toBe('other_income');
    expect(classOf(account({ group: 'expense', isOci: true }))).toBe('expense');
    expect(classOf(account({ group: 'asset', isOci: true }))).toBe('other');
    expect(classOf(account({ group: 'liability', isOci: true }))).toBe('other');
    expect(isOci(account({ group: 'income', isOci: true }))).toBe(false);
  });

  it('oci comes before cash, and cash comes before the income and expense tests', () => {
    expect(classOf(account({ group: 'equity', isOci: true, isBank: true }))).toBe('oci');
    expect(classOf(account({ group: 'income', isBank: true }))).toBe('cash');
    expect(classOf(account({ group: 'expense', isBank: true }))).toBe('cash');
  });

  it('liability and equity accounts are other', () => {
    expect(classOf(account({ group: 'liability', systemRole: 'accounts_payable' }))).toBe('other');
    expect(classOf(account({ group: 'equity' }))).toBe('other');
  });

  it('statementRole is carried through the type and is not read here', () => {
    for (const statementRole of [undefined, null, 'cash', 'revenue', 'other_income', 'fx', 'expense', 'loan']) {
      expect(classOf(account({ group: 'asset', statementRole }))).toBe('other');
      expect(classOf(account({ group: 'income', statementRole }))).toBe('revenue');
      expect(classOf(account({ group: 'expense', statementRole }))).toBe('expense');
      expect(classOf(account({ group: 'asset', isBank: true, statementRole }))).toBe('cash');
    }
  });

  it('the code is not read either', () => {
    expect(classOf(account({ group: 'income', code: '5100' }))).toBe('revenue');
    expect(classOf(account({ group: 'expense', code: '4100' }))).toBe('expense');
  });

  it('over every combination: the predicates agree with classOf, and at most one is true', () => {
    const roles: Array<string | null> = [null, FX_GAIN_LOSS_SYSTEM_ROLE, 'salary_expense'];
    let seen = 0;
    for (const group of GROUPS) {
      for (const isBank of [false, true]) {
        for (const isOciFlag of [false, true]) {
          for (const systemRole of roles) {
            const a = account({ group, isBank, isOci: isOciFlag, systemRole });
            const c = classOf(a);
            const truths = { cash: isCash(a), revenue: isRevenue(a), other_income: isOtherIncome(a), oci: isOci(a), expense: isExpense(a) };
            expect(Object.values(truths).filter(Boolean).length).toBe(c === 'other' ? 0 : 1);
            if (c !== 'other') expect(truths[c]).toBe(true);
            seen++;
          }
        }
      }
    }
    expect(seen).toBe(5 * 2 * 2 * 3);
  });

  it('on valid accounts the predicates are the plain rules of the shared design', () => {
    for (const group of GROUPS) {
      for (const systemRole of [null, FX_GAIN_LOSS_SYSTEM_ROLE, 'other']) {
        // a valid account: the bank flag only on assets, the OCI flag only on equity
        for (const isBank of group === 'asset' ? [false, true] : [false]) {
          for (const isOciFlag of group === 'equity' ? [false, true] : [false]) {
            const a = account({ group, isBank, isOci: isOciFlag, systemRole });
            expect(isCash(a)).toBe(a.isBank);
            expect(isRevenue(a)).toBe(a.group === 'income' && a.systemRole !== 'fx_gain_loss');
            expect(isOtherIncome(a)).toBe(a.group === 'income' && a.systemRole === 'fx_gain_loss');
            expect(isOci(a)).toBe(a.isOci);
            expect(isExpense(a)).toBe(a.group === 'expense');
          }
        }
      }
    }
  });
});

describe('naturalSign', () => {
  it('+1 for assets and expenses (debit balance), -1 for liabilities, equity and income', () => {
    expect(naturalSign('asset')).toBe(1);
    expect(naturalSign('expense')).toBe(1);
    expect(naturalSign('liability')).toBe(-1);
    expect(naturalSign('equity')).toBe(-1);
    expect(naturalSign('income')).toBe(-1);
  });
});
