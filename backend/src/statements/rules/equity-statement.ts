/**
 * Statement of changes in equity (Module 10, design 4.7, rule R9). Pure: no Nest, no Prisma, no database.
 *
 * Signature (open in the design, chosen here): `buildEquityStatement(accounts, figures)`. It reads `beforeFrom` and `inPeriod` only,
 * so it needs no window. Its `totals.end` is the closing equity that check 4 compares with the balance sheet
 * (`statementChecks(accounts, figures, window, { cash: cashFlow.totals.end, equity: equityStatement.totals.end })`).
 *
 *   Equity at the start of the period     minus the sum of `beforeFrom` over the equity accounts and over every income and expense
 *                                         account (the profit of earlier periods is part of equity)
 *   Profit for the period                 minus the sum of `inPeriod` over every income and expense account
 *   Other comprehensive income            equity accounts with the OCI flag, credit-positive (always shown, zero when there are none)
 *   Total comprehensive income            profit plus OCI
 *   Shares issued                         accounts with role `share_capital` (credit-positive: new capital is positive)
 *   Dividends                             accounts with role `dividends` (a negative number when dividends are paid)
 *   Other movements in retained earnings  roles `retained_earnings`, `other_equity` and no role (shown only when not zero)
 *   Equity at the end of the period       the sum of the lines above
 *
 * Every non-header equity account feeds exactly one of the four movement lines (`equityBucket`), so nothing can fall out; the
 * closing equity equals the balance-sheet equity whenever the ledger balances (check 4 protects against a builder that drops one).
 * A heading account carries no postings and is skipped, as on the balance sheet.
 *
 * Amounts are `Decimal` (PKR). The movement lines carry no account link: each stands for every account of its bucket.
 */
import { Decimal, ZERO } from '../../common/money';
import { isOci } from '../../finance/figures/account-classes';
import { equityBucket, toAccountLike } from './statement-roles';
import { figuresOf, indexFigures, isNegligible, profitOf, type AccountFigures, type AccountMeta, type StatementLine, type StatementSection } from './statement-types';

export interface EquityStatementTotals {
  /** Equity at the start of the period. */
  start: Decimal;
  /** Profit for the period. */
  profit: Decimal;
  /** Other comprehensive income of the period (OCI equity accounts). */
  oci: Decimal;
  totalComprehensiveIncome: Decimal;
  sharesIssued: Decimal;
  /** Negative when dividends were paid. */
  dividends: Decimal;
  /** Other movements in retained earnings (retained earnings, other equity, accounts with no role). */
  other: Decimal;
  /** Equity at the end of the period. This is "closing equity" of check 4. */
  end: Decimal;
}

export interface EquityStatement {
  sections: StatementSection[];
  totals: EquityStatementTotals;
}

export function buildEquityStatement(accounts: readonly AccountMeta[], figures: readonly AccountFigures[]): EquityStatement {
  const index = indexFigures(figures);

  // The profit of earlier periods is part of the opening equity (no year-end entry moves it into retained earnings, M10-D3).
  let start = profitOf(accounts, figures, 'beforeFrom');
  let oci = ZERO;
  let sharesIssued = ZERO;
  let dividends = ZERO;
  let other = ZERO;

  for (const account of accounts) {
    if (account.isHeader || account.group !== 'equity') continue;
    const f = figuresOf(index, account.id);
    start = start.minus(f.beforeFrom);
    const movement = f.inPeriod.negated();
    switch (equityBucket(account.role, isOci(toAccountLike(account)))) {
      case 'oci':
        oci = oci.plus(movement);
        break;
      case 'shares_issued':
        sharesIssued = sharesIssued.plus(movement);
        break;
      case 'dividends':
        dividends = dividends.plus(movement);
        break;
      case 'other_movements':
        other = other.plus(movement);
        break;
    }
  }

  const profit = profitOf(accounts, figures, 'inPeriod');
  const totalComprehensiveIncome = profit.plus(oci);
  const end = start.plus(totalComprehensiveIncome).plus(sharesIssued).plus(dividends).plus(other);

  const lines: StatementLine[] = [
    { key: 'eq:open', label: 'Equity at the start of the period', depth: 0, amount: start, isSubtotal: true },
    { key: 'eq:profit', label: 'Profit for the period', depth: 1, amount: profit },
    { key: 'eq:oci', label: 'Other comprehensive income', depth: 1, amount: oci },
    { key: 'eq:tci', label: 'Total comprehensive income', depth: 0, amount: totalComprehensiveIncome, isSubtotal: true },
    { key: 'eq:shares', label: 'Shares issued', depth: 1, amount: sharesIssued },
    { key: 'eq:div', label: 'Dividends', depth: 1, amount: dividends },
  ];
  if (!isNegligible(other)) lines.push({ key: 'eq:other', label: 'Other movements in retained earnings', depth: 1, amount: other });
  lines.push({ key: 'eq:close', label: 'Equity at the end of the period', depth: 0, amount: end, isTotal: true });

  return {
    sections: [{ title: 'Movements', lines }],
    totals: { start, profit, oci, totalComprehensiveIncome, sharesIssued, dividends, other, end },
  };
}
