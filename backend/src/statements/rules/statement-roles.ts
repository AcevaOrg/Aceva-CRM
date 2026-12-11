/**
 * Statement roles (Module 10, design 3.2 and 4.2): the one label per ledger account that says what the account IS, and the pure
 * functions that derive everything else from it. No Nest, no Prisma, no database.
 *
 *   - `STATEMENT_ROLES`        the 24 values of the enum `account_statement_role`.
 *   - `roleAllowedForGroup`    R5: which roles fit which account group (the database checks the same table).
 *   - `defaultStatementRole`   R3: the guess for an account that has no role yet (the migration backfill mirrors it in SQL).
 *   - `cashFlowSection`        R4: the cash-flow bucket of a role.
 *   - `incomeSection`          which income-statement section an income or expense account lands in.
 *   - `equityBucket`           which line of the statement of changes in equity an equity account feeds.
 *   - `isCashAccount`, `cashFlowSectionOf`  the same rules applied to a whole account (they also read the bank flag).
 *
 * Signatures the design leaves open, as chosen here:
 *   - `incomeSection(role, group)` also takes the group, because a NULL role on an income account means revenue and on an expense
 *     account means an operating expense (design 4.5).
 *   - `cashFlowSection(role, isOci)` returns null for an account with no role (it is in no cash-flow bucket, which is exactly what
 *     check 3 catches); `cashFlowSectionOf(account)` adds the bank flag and the profit-and-loss groups on top.
 *   - A role that does not fit the group (the database refuses it, so only bad test data has one) is treated like no role.
 *   - `defaultStatementRole` takes the shared `AccountLike` plus the flag `requiresOwnerApproval` ("report to the Owner").
 *
 * The cash, OCI and expense definitions come from `finance/figures/account-classes.ts` (the one shared file); nothing here
 * redefines "is this cash?" or "is this OCI?" on its own.
 */
import { isCash, isOci, type AccountGroup, type AccountLike } from '../../finance/figures/account-classes';
import type { AccountMeta } from './statement-types';

/** The 24 roles, in the order of the design table (by group; `fx` is one value valid in income or expense). */
export const STATEMENT_ROLES = [
  // asset
  'cash',
  'receivable',
  'prepayment',
  'tax_asset',
  'other_asset',
  'fixed_asset',
  'accumulated_depreciation',
  // liability
  'payable',
  'salary_payable',
  'tax_payable',
  'accrued',
  'customer_advance',
  'other_liability',
  'loan',
  // equity
  'share_capital',
  'retained_earnings',
  'dividends',
  'other_equity',
  // income
  'revenue',
  'other_income',
  'fx',
  // expense
  'expense',
  'depreciation',
  'finance_cost',
] as const;

export type StatementRole = (typeof STATEMENT_ROLES)[number];

export function isStatementRole(value: unknown): value is StatementRole {
  return typeof value === 'string' && (STATEMENT_ROLES as readonly string[]).includes(value);
}

/** R5: the roles each group may carry. Null (not mapped yet) is allowed everywhere and is not listed. */
const ROLES_BY_GROUP: Record<AccountGroup, readonly StatementRole[]> = {
  asset: ['cash', 'receivable', 'prepayment', 'tax_asset', 'other_asset', 'fixed_asset', 'accumulated_depreciation'],
  liability: ['payable', 'salary_payable', 'tax_payable', 'accrued', 'customer_advance', 'other_liability', 'loan'],
  equity: ['share_capital', 'retained_earnings', 'dividends', 'other_equity'],
  income: ['revenue', 'other_income', 'fx'],
  expense: ['expense', 'depreciation', 'finance_cost', 'fx'],
};

/** R5: may an account of this group carry this role? */
export function roleAllowedForGroup(role: StatementRole, group: AccountGroup): boolean {
  return ROLES_BY_GROUP[group].includes(role);
}

/** The roles an account of the group may carry (for the role select of the Accounts screen). */
export function rolesForGroup(group: AccountGroup): readonly StatementRole[] {
  return ROLES_BY_GROUP[group];
}

/** The role an account is treated as having: its own when it fits the group, otherwise none. */
function effectiveRole(role: StatementRole | null, group: AccountGroup): StatementRole | null {
  return role !== null && roleAllowedForGroup(role, group) ? role : null;
}

/* ------------------------------------------------------------------ R3: the default role */

/** The fields `defaultStatementRole` reads: the shared account fields plus the "report to the Owner" flag. */
export type RoleDefaultInput = AccountLike & { requiresOwnerApproval?: boolean };

/** The system roles that already say what an account is (`ledger_accounts.system_role`). */
const ROLE_OF_SYSTEM_ROLE: Readonly<Record<string, StatementRole>> = {
  accounts_receivable: 'receivable',
  accounts_payable: 'payable',
  salary_payable: 'salary_payable',
  tax_payable: 'tax_payable',
  payroll_deductions: 'accrued',
  employee_advances: 'prepayment',
  salary_expense: 'expense',
  fx_gain_loss: 'fx',
};

/**
 * R3: the role to give an account that has none (also what the migration backfills for rows that already exist).
 * Order: a bank asset is `cash`; a system role names its own role; income is `revenue`, expense is `expense`; a liability flagged
 * "report to the Owner" is a `loan`; an equity account flagged is `share_capital`, any other equity account is
 * `retained_earnings` (an OCI equity account is `other_equity`: it is neither capital nor retained profit). Everything else
 * (an asset with no system role, an unflagged liability) stays null: the accountant decides.
 */
export function defaultStatementRole(account: RoleDefaultInput): StatementRole | null {
  if (account.group === 'asset' && isCash(account)) return 'cash';

  const named = account.systemRole ? ROLE_OF_SYSTEM_ROLE[account.systemRole] : undefined;
  if (named && roleAllowedForGroup(named, account.group)) return named;

  switch (account.group) {
    case 'income':
      return 'revenue';
    case 'expense':
      return 'expense';
    case 'liability':
      return account.requiresOwnerApproval ? 'loan' : null;
    case 'equity':
      if (isOci(account)) return 'other_equity';
      return account.requiresOwnerApproval ? 'share_capital' : 'retained_earnings';
    default:
      return null;
  }
}

/* ------------------------------------------------------------------ R4: cash-flow section */

export type CashFlowSection =
  | 'cash' // the cash being explained
  | 'operating' // change in working capital
  | 'operating_addback' // accumulated depreciation: added back to profit
  | 'investing'
  | 'financing'
  | 'oci' // an equity account with the OCI flag: one non-cash line in operating
  | 'profit_and_loss'; // already inside net profit

/**
 * R4: the cash-flow section of a role. Returns null when there is no role (an unmapped account is in no bucket).
 * `isOci` is the flag of an equity account; it wins over the equity roles and also covers an OCI account that has no role yet.
 */
export function cashFlowSection(role: StatementRole | null, isOciFlag = false): CashFlowSection | null {
  if (isOciFlag && (role === null || ROLES_BY_GROUP.equity.includes(role))) return 'oci';
  switch (role) {
    case null:
      return null;
    case 'cash':
      return 'cash';
    case 'receivable':
    case 'prepayment':
    case 'tax_asset':
    case 'other_asset':
    case 'payable':
    case 'salary_payable':
    case 'tax_payable':
    case 'accrued':
    case 'customer_advance':
    case 'other_liability':
      return 'operating';
    case 'accumulated_depreciation':
      return 'operating_addback';
    case 'fixed_asset':
      return 'investing';
    case 'loan':
    case 'share_capital':
    case 'dividends':
    case 'retained_earnings':
    case 'other_equity':
      return 'financing';
    case 'revenue':
    case 'other_income':
    case 'fx':
    case 'expense':
    case 'depreciation':
    case 'finance_cost':
      return 'profit_and_loss';
  }
}

/**
 * A cash account: an asset with role `cash`, or with the bank flag while the role is not set yet (design 4.4). The role `cash` fits
 * only an asset, so any other group is never cash.
 */
export function isCashAccount(account: Pick<AccountMeta, 'role' | 'isBank' | 'isOci' | 'group'>): boolean {
  if (account.group !== 'asset') return false;
  return account.role === 'cash' || (account.role === null && isCash(toAccountLike(account)));
}

/**
 * The cash-flow section of a whole account: a cash account is `cash`; every income and expense account is `profit_and_loss`
 * (a null role there counts as revenue or an operating expense, design 4.5); the rest follow their role. Null = unmapped.
 */
export function cashFlowSectionOf(account: Pick<AccountMeta, 'role' | 'isBank' | 'isOci' | 'group'>): CashFlowSection | null {
  if (isCashAccount(account)) return 'cash';
  if (account.group === 'income' || account.group === 'expense') return 'profit_and_loss';
  return cashFlowSection(effectiveRole(account.role, account.group), account.isOci && account.group === 'equity');
}

/** The shared `AccountLike` of an account (the system role is not needed by the predicates used here). */
export function toAccountLike(account: Pick<AccountMeta, 'isBank' | 'isOci' | 'group'> & { code?: string }): AccountLike {
  return { code: account.code ?? '', group: account.group, isBank: account.isBank, isOci: account.isOci, systemRole: null };
}

/* ------------------------------------------------------------------ income-statement section */

export type IncomeSection = 'revenue' | 'operating_expenses' | 'other';

/**
 * The income-statement section of an income or expense account (design 4.5). Revenue: income roles `revenue` and null.
 * Operating expenses: expense roles `expense`, `depreciation` and null. Other income and costs: `other_income` and `fx` on an
 * income account; `finance_cost` and `fx` on an expense account. Any other group has no section (null).
 */
export function incomeSection(role: StatementRole | null, group: AccountGroup): IncomeSection | null {
  const own = effectiveRole(role, group);
  if (group === 'income') return own === 'other_income' || own === 'fx' ? 'other' : 'revenue';
  if (group === 'expense') return own === 'finance_cost' || own === 'fx' ? 'other' : 'operating_expenses';
  return null;
}

/* ------------------------------------------------------------------ equity bucket */

export type EquityBucket = 'shares_issued' | 'dividends' | 'other_movements' | 'oci';

/**
 * Which line of the statement of changes in equity an equity account feeds (design 4.7): OCI accounts feed the OCI line;
 * `share_capital` feeds "Shares issued"; `dividends` feeds "Dividends"; `retained_earnings`, `other_equity` and a null role feed
 * "Other movements in retained earnings".
 */
export function equityBucket(role: StatementRole | null, isOciFlag = false): EquityBucket {
  if (isOciFlag) return 'oci';
  if (role === 'share_capital') return 'shares_issued';
  if (role === 'dividends') return 'dividends';
  return 'other_movements';
}
