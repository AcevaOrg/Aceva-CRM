/**
 * The ONE definition of the words used by the statements (Module 10), the graphs and the spreadsheet (Module 11) and the home
 * cards (Module 12): cash, revenue, other income, expense and other comprehensive income (OCI). Pure, no Nest and no database.
 * Nobody writes their own "is this revenue?" test; they call this file, so every screen gives the same number.
 *
 * Precedence, first match wins (an account is in exactly one class):
 *   1. oci           an EQUITY account with the OCI flag (M10-D2: OCI lives on equity accounts only; the database refuses the flag on
 *                    any other group, and a flag on another group is ignored here). Never part of profit.
 *   2. cash          a bank account (the `is_bank` flag; petty cash and wallets must carry it, the accountant confirms).
 *   3. other_income  group income with the system role `fx_gain_loss` (exchange gain or loss: in profit, plan 14; can be negative).
 *   4. revenue       any other income account. A NULL system role is revenue (a Prisma filter `not: 'fx_gain_loss'` would drop it).
 *   5. expense       group expense.
 *   6. other         everything else (receivables, payables, loans, capital, ...).
 *
 * `statementRole` (Module 10's `ledger_accounts.statement_role`) is carried through the type so one account object serves every
 * module, but it is NOT read here. Cash-flow sections and statement roles belong to `statements/rules/statement-roles.ts`.
 */
import type { AccountGroup } from '@aceva/contracts';

export type { AccountGroup };

export type AccountClass = 'cash' | 'revenue' | 'other_income' | 'expense' | 'oci' | 'other';

/** The fields of a ledger account that decide its class. Any object with these fields works (a Prisma row, a view, a test literal). */
export interface AccountLike {
  code: string;
  group: AccountGroup;
  isBank: boolean;
  isOci: boolean;
  /** `ledger_accounts.system_role`, for example 'fx_gain_loss', 'salary_expense'. */
  systemRole: string | null;
  /** Module 10's role label (24 values). Carried, not read. */
  statementRole?: string | null;
}

/** The system role of the exchange gain or loss account. */
export const FX_GAIN_LOSS_SYSTEM_ROLE = 'fx_gain_loss';

/** The class of an account (see the precedence above). */
export function classOf(a: AccountLike): AccountClass {
  if (a.isOci && a.group === 'equity') return 'oci';
  if (a.isBank) return 'cash';
  if (a.group === 'income') return a.systemRole === FX_GAIN_LOSS_SYSTEM_ROLE ? 'other_income' : 'revenue';
  if (a.group === 'expense') return 'expense';
  return 'other';
}

/** A bank account (the development chart has 1100 and 1110). */
export const isCash = (a: AccountLike): boolean => classOf(a) === 'cash';

/** Service income: group income, not the exchange account. */
export const isRevenue = (a: AccountLike): boolean => classOf(a) === 'revenue';

/** Exchange gain or loss: group income with the system role `fx_gain_loss`. It goes to profit and loss. */
export const isOtherIncome = (a: AccountLike): boolean => classOf(a) === 'other_income';

/** Other comprehensive income: an equity account with the OCI flag. None in the development chart. */
export const isOci = (a: AccountLike): boolean => classOf(a) === 'oci';

/** Group expense. */
export const isExpense = (a: AccountLike): boolean => classOf(a) === 'expense';

/**
 * +1 when the natural balance of the group is a debit (assets and expenses), -1 for the rest. The same rule and the same
 * results as `naturalSign` in `ledger-query.service.ts` (a test compares the two); it is written here as well so that the pure
 * rule files of Modules 10 to 12 do not have to load a Nest service and the Prisma client to use it.
 */
export const naturalSign = (group: AccountGroup): 1 | -1 => (group === 'asset' || group === 'expense' ? 1 : -1);
