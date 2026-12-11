import { describe, expect, it } from 'vitest';
import { DEV_CHART } from '../../../prisma/seed-cycle3';
import type { AccountGroup, AccountLike } from '../../finance/figures/account-classes';
import { GOLDEN_ACCOUNTS, GOLDEN_DEV_ACCOUNTS, GOLDEN_OCI_ACCOUNT } from './golden-fixtures';
import {
  cashFlowSection,
  cashFlowSectionOf,
  defaultStatementRole,
  equityBucket,
  incomeSection,
  isCashAccount,
  isStatementRole,
  roleAllowedForGroup,
  rolesForGroup,
  STATEMENT_ROLES,
  toAccountLike,
  type CashFlowSection,
  type RoleDefaultInput,
  type StatementRole,
} from './statement-roles';

const GROUPS: AccountGroup[] = ['asset', 'liability', 'equity', 'income', 'expense'];

/** Design 3.2, copied as plain text (not read from the implementation), so a wrong table fails here. */
const ALLOWED: Record<AccountGroup, StatementRole[]> = {
  asset: ['cash', 'receivable', 'prepayment', 'tax_asset', 'other_asset', 'fixed_asset', 'accumulated_depreciation'],
  liability: ['payable', 'salary_payable', 'tax_payable', 'accrued', 'customer_advance', 'other_liability', 'loan'],
  equity: ['share_capital', 'retained_earnings', 'dividends', 'other_equity'],
  income: ['revenue', 'other_income', 'fx'],
  expense: ['expense', 'depreciation', 'finance_cost', 'fx'],
};

function account(over: Partial<RoleDefaultInput> & { group: AccountGroup }): RoleDefaultInput {
  return { code: '9999', isBank: false, isOci: false, systemRole: null, requiresOwnerApproval: false, ...over };
}

describe('the 24 statement roles', () => {
  it('has exactly 24 distinct values', () => {
    expect(STATEMENT_ROLES).toHaveLength(24);
    expect(new Set(STATEMENT_ROLES).size).toBe(24);
  });

  it('is the union of the five group tables (fx is the only role in two groups)', () => {
    const union = new Set(Object.values(ALLOWED).flat());
    expect([...union].sort()).toEqual([...STATEMENT_ROLES].sort());
    const counts = new Map<string, number>();
    for (const roles of Object.values(ALLOWED)) for (const r of roles) counts.set(r, (counts.get(r) ?? 0) + 1);
    expect([...counts].filter(([, n]) => n > 1)).toEqual([['fx', 2]]);
  });

  it('isStatementRole accepts the 24 and nothing else', () => {
    for (const role of STATEMENT_ROLES) expect(isStatementRole(role)).toBe(true);
    for (const bad of ['', 'Cash', 'oci', 'cash_flow', null, undefined, 3, {}]) expect(isStatementRole(bad)).toBe(false);
  });
});

describe('R5: roleAllowedForGroup, every role against every group', () => {
  for (const role of STATEMENT_ROLES) {
    for (const group of GROUPS) {
      const expected = ALLOWED[group].includes(role);
      it(`${role} in ${group}: ${expected ? 'allowed' : 'refused'}`, () => {
        expect(roleAllowedForGroup(role, group)).toBe(expected);
      });
    }
  }

  it('the examples of the design: loan is not an asset role', () => {
    expect(roleAllowedForGroup('loan', 'asset')).toBe(false);
    expect(roleAllowedForGroup('loan', 'liability')).toBe(true);
  });

  it('rolesForGroup lists the same roles as the table', () => {
    for (const group of GROUPS) expect([...rolesForGroup(group)].sort()).toEqual([...ALLOWED[group]].sort());
  });
});

describe('R3: defaultStatementRole on the 17 development accounts (prisma/seed-cycle3.ts DEV_CHART)', () => {
  /** The roles of design 3.2, one per account. */
  const EXPECTED: Record<string, StatementRole> = {
    '1100': 'cash',
    '1110': 'cash',
    '1200': 'receivable',
    '1300': 'prepayment',
    '2100': 'payable',
    '2200': 'salary_payable',
    '2300': 'tax_payable',
    '2400': 'accrued',
    '2500': 'loan',
    '3100': 'share_capital',
    '3200': 'share_capital',
    '3300': 'retained_earnings',
    '4100': 'revenue',
    '4900': 'fx',
    '5100': 'expense',
    '5200': 'expense',
    '5300': 'expense',
  };

  const chart: RoleDefaultInput[] = DEV_CHART.map((a) => ({
    code: a.code,
    group: a.group,
    isBank: a.isBank ?? false,
    isOci: false,
    systemRole: a.systemRole ?? null,
    requiresOwnerApproval: a.requiresOwnerApproval ?? false,
  }));

  it('the seed has the 17 accounts these tests pin', () => {
    expect(chart.map((a) => a.code).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  for (const a of chart) {
    it(`${a.code} (${a.group}) gets ${EXPECTED[a.code]}`, () => {
      expect(defaultStatementRole(a)).toBe(EXPECTED[a.code]);
    });
  }

  it('every default is a role its group allows', () => {
    for (const a of chart) expect(roleAllowedForGroup(defaultStatementRole(a)!, a.group)).toBe(true);
  });

  it('the golden chart carries exactly these roles for the development accounts', () => {
    for (const a of GOLDEN_DEV_ACCOUNTS) expect(a.role, a.code).toBe(EXPECTED[a.code]);
    expect(GOLDEN_DEV_ACCOUNTS).toHaveLength(17);
  });

  it('every account of the golden chart carries a role its group allows', () => {
    for (const a of [...GOLDEN_ACCOUNTS, GOLDEN_OCI_ACCOUNT]) expect(roleAllowedForGroup(a.role!, a.group), a.code).toBe(true);
  });
});

describe('R3: defaultStatementRole, the edge cases', () => {
  it('an asset with no role and no system role stays unmapped', () => {
    expect(defaultStatementRole(account({ group: 'asset' }))).toBeNull();
  });

  it('a bank asset is cash, even with another system role', () => {
    expect(defaultStatementRole(account({ group: 'asset', isBank: true }))).toBe('cash');
    expect(defaultStatementRole(account({ group: 'asset', isBank: true, systemRole: 'employee_advances' }))).toBe('cash');
  });

  it('each system role gives its own role', () => {
    const cases: Array<[AccountGroup, string, StatementRole]> = [
      ['asset', 'accounts_receivable', 'receivable'],
      ['liability', 'accounts_payable', 'payable'],
      ['liability', 'salary_payable', 'salary_payable'],
      ['liability', 'tax_payable', 'tax_payable'],
      ['liability', 'payroll_deductions', 'accrued'],
      ['asset', 'employee_advances', 'prepayment'],
      ['expense', 'salary_expense', 'expense'],
      ['income', 'fx_gain_loss', 'fx'],
    ];
    for (const [group, systemRole, role] of cases) expect(defaultStatementRole(account({ group, systemRole })), systemRole).toBe(role);
  });

  it('a liability is a loan only when it is flagged "report to the Owner"; otherwise unmapped', () => {
    expect(defaultStatementRole(account({ group: 'liability', requiresOwnerApproval: true }))).toBe('loan');
    expect(defaultStatementRole(account({ group: 'liability' }))).toBeNull();
  });

  it('an equity account is share capital when flagged, retained earnings otherwise', () => {
    expect(defaultStatementRole(account({ group: 'equity', requiresOwnerApproval: true }))).toBe('share_capital');
    expect(defaultStatementRole(account({ group: 'equity' }))).toBe('retained_earnings');
  });

  it('an OCI equity account is other equity (neither capital nor retained profit)', () => {
    expect(defaultStatementRole(account({ group: 'equity', isOci: true }))).toBe('other_equity');
    expect(defaultStatementRole(account({ group: 'equity', isOci: true, requiresOwnerApproval: true }))).toBe('other_equity');
  });

  it('income defaults to revenue and expense to expense', () => {
    expect(defaultStatementRole(account({ group: 'income' }))).toBe('revenue');
    expect(defaultStatementRole(account({ group: 'expense' }))).toBe('expense');
  });

  it('the flag requiresOwnerApproval may be missing (treated as false)', () => {
    const plain: AccountLike = { code: '1', group: 'liability', isBank: false, isOci: false, systemRole: null };
    expect(defaultStatementRole(plain)).toBeNull();
  });

  it('a system role that does not fit the group is ignored and the group default applies', () => {
    expect(defaultStatementRole(account({ group: 'income', systemRole: 'salary_expense' }))).toBe('revenue');
    expect(defaultStatementRole(account({ group: 'asset', systemRole: 'accounts_payable' }))).toBeNull();
    expect(defaultStatementRole(account({ group: 'asset', systemRole: 'something_unknown' }))).toBeNull();
  });

  it('a bank flag on a non-asset account is not cash (the role cash fits only an asset)', () => {
    expect(defaultStatementRole(account({ group: 'liability', isBank: true }))).toBeNull();
    expect(defaultStatementRole(account({ group: 'liability', isBank: true, requiresOwnerApproval: true }))).toBe('loan');
  });
});

describe('R4: cashFlowSection of every role', () => {
  const EXPECTED: Record<StatementRole, CashFlowSection> = {
    cash: 'cash',
    receivable: 'operating',
    prepayment: 'operating',
    tax_asset: 'operating',
    other_asset: 'operating',
    payable: 'operating',
    salary_payable: 'operating',
    tax_payable: 'operating',
    accrued: 'operating',
    customer_advance: 'operating',
    other_liability: 'operating',
    accumulated_depreciation: 'operating_addback',
    fixed_asset: 'investing',
    loan: 'financing',
    share_capital: 'financing',
    dividends: 'financing',
    retained_earnings: 'financing',
    other_equity: 'financing',
    revenue: 'profit_and_loss',
    other_income: 'profit_and_loss',
    fx: 'profit_and_loss',
    expense: 'profit_and_loss',
    depreciation: 'profit_and_loss',
    finance_cost: 'profit_and_loss',
  };

  it('covers all 24 roles', () => {
    expect(Object.keys(EXPECTED).sort()).toEqual([...STATEMENT_ROLES].sort());
  });

  for (const role of STATEMENT_ROLES) {
    it(`${role} is ${EXPECTED[role]}`, () => {
      expect(cashFlowSection(role, false)).toBe(EXPECTED[role]);
      expect(cashFlowSection(role)).toBe(EXPECTED[role]);
    });
  }

  it('the examples of the design', () => {
    expect(cashFlowSection('receivable')).toBe('operating');
    expect(cashFlowSection('fixed_asset')).toBe('investing');
    expect(cashFlowSection('dividends')).toBe('financing');
    expect(cashFlowSection('accumulated_depreciation')).toBe('operating_addback');
  });

  it('any equity account with the OCI flag is oci', () => {
    for (const role of ALLOWED.equity) expect(cashFlowSection(role, true), role).toBe('oci');
    expect(cashFlowSection(null, true)).toBe('oci');
  });

  it('the OCI flag does not change a role outside equity', () => {
    expect(cashFlowSection('loan', true)).toBe('financing');
    expect(cashFlowSection('receivable', true)).toBe('operating');
  });

  it('no role is in no bucket', () => {
    expect(cashFlowSection(null, false)).toBeNull();
    expect(cashFlowSection(null)).toBeNull();
  });
});

describe('cashFlowSectionOf and isCashAccount (whole accounts)', () => {
  const meta = (over: Partial<{ role: StatementRole | null; isBank: boolean; isOci: boolean; group: AccountGroup }>) => ({ role: null, isBank: false, isOci: false, group: 'asset' as AccountGroup, ...over });

  it('a bank account with no role is cash; a role of cash without the bank flag is cash too (petty cash)', () => {
    expect(isCashAccount(meta({ isBank: true }))).toBe(true);
    expect(isCashAccount(meta({ role: 'cash' }))).toBe(true);
    expect(isCashAccount(meta({ role: 'cash', isBank: true }))).toBe(true);
  });

  it('an account with another role is not cash, and an ordinary asset with no role is not cash', () => {
    expect(isCashAccount(meta({ role: 'receivable' }))).toBe(false);
    expect(isCashAccount(meta({}))).toBe(false);
    expect(isCashAccount(meta({ role: 'receivable', isBank: true }))).toBe(false);
  });

  it('only an asset can be cash', () => {
    for (const group of ['liability', 'equity', 'income', 'expense'] as AccountGroup[]) {
      expect(isCashAccount(meta({ group, isBank: true })), group).toBe(false);
      expect(isCashAccount(meta({ group, role: 'cash' })), group).toBe(false);
    }
  });

  it('cash accounts are cash', () => {
    expect(cashFlowSectionOf(meta({ role: 'cash' }))).toBe('cash');
    expect(cashFlowSectionOf(meta({ isBank: true }))).toBe('cash');
  });

  it('income and expense accounts are profit and loss, with or without a role', () => {
    for (const group of ['income', 'expense'] as AccountGroup[]) {
      expect(cashFlowSectionOf(meta({ group }))).toBe('profit_and_loss');
    }
    expect(cashFlowSectionOf(meta({ group: 'expense', role: 'finance_cost' }))).toBe('profit_and_loss');
  });

  it('a balance-sheet account follows its role; with no role it is unmapped (null)', () => {
    expect(cashFlowSectionOf(meta({ role: 'fixed_asset' }))).toBe('investing');
    expect(cashFlowSectionOf(meta({ group: 'liability', role: 'loan' }))).toBe('financing');
    expect(cashFlowSectionOf(meta({ group: 'liability' }))).toBeNull();
    expect(cashFlowSectionOf(meta({ group: 'equity' }))).toBeNull();
    expect(cashFlowSectionOf(meta({}))).toBeNull();
  });

  it('an equity account with the OCI flag is oci, with or without a role', () => {
    expect(cashFlowSectionOf(meta({ group: 'equity', isOci: true, role: 'other_equity' }))).toBe('oci');
    expect(cashFlowSectionOf(meta({ group: 'equity', isOci: true }))).toBe('oci');
  });

  it('the OCI flag on a non-equity account is ignored (OCI is equity only)', () => {
    expect(cashFlowSectionOf(meta({ group: 'liability', isOci: true, role: 'loan' }))).toBe('financing');
  });

  it('a role that does not fit the group counts as no role', () => {
    expect(cashFlowSectionOf(meta({ group: 'liability', role: 'cash' }))).toBeNull();
    expect(cashFlowSectionOf(meta({ group: 'equity', role: 'fixed_asset' }))).toBeNull();
  });

  it('toAccountLike carries the flags the shared predicates read', () => {
    expect(toAccountLike({ group: 'asset', isBank: true, isOci: false })).toEqual({ code: '', group: 'asset', isBank: true, isOci: false, systemRole: null });
    expect(toAccountLike({ code: '1100', group: 'asset', isBank: true, isOci: false }).code).toBe('1100');
  });
});

describe('incomeSection', () => {
  it('income: revenue and no role are revenue; other_income and fx are other', () => {
    expect(incomeSection('revenue', 'income')).toBe('revenue');
    expect(incomeSection(null, 'income')).toBe('revenue');
    expect(incomeSection('other_income', 'income')).toBe('other');
    expect(incomeSection('fx', 'income')).toBe('other');
  });

  it('expense: expense, depreciation and no role are operating expenses; finance_cost and fx are other', () => {
    expect(incomeSection('expense', 'expense')).toBe('operating_expenses');
    expect(incomeSection('depreciation', 'expense')).toBe('operating_expenses');
    expect(incomeSection(null, 'expense')).toBe('operating_expenses');
    expect(incomeSection('finance_cost', 'expense')).toBe('other');
    expect(incomeSection('fx', 'expense')).toBe('other');
  });

  it('a role that does not fit the group falls back to the group default', () => {
    expect(incomeSection('finance_cost', 'income')).toBe('revenue');
    expect(incomeSection('revenue', 'expense')).toBe('operating_expenses');
  });

  it('balance-sheet groups have no income section', () => {
    for (const group of ['asset', 'liability', 'equity'] as AccountGroup[]) expect(incomeSection('cash', group)).toBeNull();
  });
});

describe('equityBucket', () => {
  it('share capital feeds shares issued, dividends feed dividends', () => {
    expect(equityBucket('share_capital')).toBe('shares_issued');
    expect(equityBucket('dividends')).toBe('dividends');
  });

  it('retained earnings, other equity and no role feed other movements', () => {
    expect(equityBucket('retained_earnings')).toBe('other_movements');
    expect(equityBucket('other_equity')).toBe('other_movements');
    expect(equityBucket(null)).toBe('other_movements');
  });

  it('the OCI flag wins over any role', () => {
    for (const role of [...ALLOWED.equity, null] as Array<StatementRole | null>) expect(equityBucket(role, true)).toBe('oci');
  });
});
