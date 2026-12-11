/**
 * The internal types of the statement rules (Module 10, design 4.1) and the two tiny helpers every builder uses.
 * Pure: no Nest, no Prisma, no database. Money is `Decimal` (`common/money.ts`); days are 'YYYY-MM-DD' strings.
 *
 * These types are NOT the API contract. A later task maps them to the contract views (`FinancialStatementView`: amounts become
 * decimal strings with two decimals, a heading row's null amount becomes an empty string, the check set becomes an array).
 * `packages/contracts/src/statements.ts` is deliberately not imported here.
 *
 * Amounts: every figure is the sum of (base debit minus base credit) of POSTED lines in PKR ("net"). A statement line shows the
 * natural-sign value (assets and expenses debit-positive, the rest credit-positive; revenue positive, expenses negative).
 */
import { Decimal, ZERO } from '../../common/money';
import { financeYearOf } from '../../common/finance-year';
import type { AccountGroup } from '../../finance/figures/account-classes';
import type { StatementRole } from './statement-roles';

export type { AccountGroup };

/** One ledger account as the rules see it. */
export interface AccountMeta {
  id: string;
  code: string;
  name: string;
  group: AccountGroup;
  /** `ledger_accounts.statement_role`; null = not mapped yet. */
  role: StatementRole | null;
  /** The OCI flag (equity accounts only, a database check). */
  isOci: boolean;
  isBank: boolean;
  parentId: string | null;
  /** True for a heading account that has children (it carries no postings). */
  isHeader: boolean;
  currency: 'PKR' | 'USD';
}

/**
 * The posted figures of one account, all in base PKR as net (debit minus credit). The windows are fixed by `Window`:
 *   beforeFrom  dated before `from`            inPeriod  dated from `from` to `to`        uptoTo  dated on or before `to`
 *   beforeFy    dated before `fyStart`         fyToDate  dated from `fyStart` to `to`
 *   fxOnCash    the part of `inPeriod` on cash accounts that belongs to a pure exchange entry (cash and fx accounts only)
 *   foreign     USD accounts only: USD debit minus credit of USD-currency lines up to `to`; null for PKR accounts
 */
export interface AccountFigures {
  accountId: string;
  beforeFrom: Decimal;
  inPeriod: Decimal;
  uptoTo: Decimal;
  beforeFy: Decimal;
  fyToDate: Decimal;
  fxOnCash: Decimal;
  foreign: Decimal | null;
}

/** The names of the six net figures (everything of `AccountFigures` except `foreign`). */
export type FigureKey = 'beforeFrom' | 'inPeriod' | 'uptoTo' | 'beforeFy' | 'fyToDate' | 'fxOnCash';

/** A statement window: the range, and the finance year that holds `to` (`fyStart = financeYearOf(to, fyStartMonth).from`). */
export interface Window {
  from: string;
  to: string;
  fyStart: string;
  fyStartMonth: number;
}

/** Build the window of a range: the finance-year start comes from the shared helper (`common/finance-year.ts`). */
export function windowOf(from: string, to: string, fyStartMonth: number): Window {
  return { from, to, fyStart: financeYearOf(to, fyStartMonth).from, fyStartMonth };
}

/** One row of a statement. A heading row (a header account) has a null amount. */
export interface StatementLine {
  key: string;
  accountId?: string;
  code?: string;
  label: string;
  depth: number;
  amount: Decimal | null;
  isHeading?: boolean;
  isTotal?: boolean;
  isSubtotal?: boolean;
  note?: string;
}

export interface StatementSection {
  title: string;
  lines: StatementLine[];
}

export interface CheckSide {
  label: string;
  amount: Decimal;
}

/** One built-in check: the same figure reached by two routes. `pass` is exact equality in PKR. */
export interface StatementCheck {
  label: string;
  left: CheckSide;
  right: CheckSide;
  pass: boolean;
}

/** Which statement a check belongs to (design 4.10, checks 1 to 6 in this order). */
export type CheckedStatement = 'balance-sheet' | 'income' | 'cash-flow' | 'equity' | 'comprehensive' | 'trial-balance';

export type StatementWarningCode = 'unmapped_account' | 'usd_not_revalued';

/** A warning does not block anything by itself. */
export interface StatementWarning {
  code: StatementWarningCode;
  message: string;
  accountId?: string;
}

/* ------------------------------------------------------------------ helpers */

/** Amounts under half a paisa are zero lines (PKR sums are exact two-decimal numbers, so this means "exactly zero"). */
const HALF_PAISA = new Decimal('0.005');

export function isNegligible(amount: Decimal): boolean {
  return amount.abs().lt(HALF_PAISA);
}

/** All-zero figures for an account that has no posted line. */
export function emptyFigures(accountId: string): AccountFigures {
  return { accountId, beforeFrom: ZERO, inPeriod: ZERO, uptoTo: ZERO, beforeFy: ZERO, fyToDate: ZERO, fxOnCash: ZERO, foreign: null };
}

/** Figures by account id. An account missing from the list has no posted lines. */
export type FigureIndex = ReadonlyMap<string, AccountFigures>;

export function indexFigures(figures: readonly AccountFigures[]): FigureIndex {
  return new Map(figures.map((f) => [f.accountId, f]));
}

export function figuresOf(index: FigureIndex, accountId: string): AccountFigures {
  return index.get(accountId) ?? emptyFigures(accountId);
}

export function isProfitAndLoss(account: Pick<AccountMeta, 'group'>): boolean {
  return account.group === 'income' || account.group === 'expense';
}

/**
 * Profit over one figure window: minus the sum of the figure over every income and expense account (by group, headers
 * included, so a posting on a header account is still counted). `profitOf(.., 'inPeriod')` is the net profit of the period.
 */
export function profitOf(accounts: readonly AccountMeta[], figures: readonly AccountFigures[], key: FigureKey): Decimal {
  const index = indexFigures(figures);
  let total = ZERO;
  for (const a of accounts) if (isProfitAndLoss(a)) total = total.minus(figuresOf(index, a.id)[key]);
  return total;
}

/** Account order of every statement: by code, numbers compared as numbers (999 before 1000). */
export function byCode(a: Pick<AccountMeta, 'code'>, b: Pick<AccountMeta, 'code'>): number {
  return a.code.localeCompare(b.code, 'en', { numeric: true });
}
