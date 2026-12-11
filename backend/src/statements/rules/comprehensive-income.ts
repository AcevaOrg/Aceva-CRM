/**
 * Statement of comprehensive income (Module 10, design 4.8, rule R10). Pure: no Nest, no Prisma, no database.
 *
 * Signature (open in the design, chosen here): `buildComprehensiveIncome(accounts, figures)`; it reads `inPeriod` only and builds
 * the income statement itself, so it needs nothing from the caller.
 *
 * Sections: "Profit or loss" (Revenue; Expenses net of other income; Net profit for the period) and "Other comprehensive income"
 * (Items that will not be reclassified to profit or loss = the OCI total, with the note "None this period: exchange differences
 * go to profit or loss" when it is zero; Total comprehensive income).
 *
 * Two routes to the net profit (check 5): `netProfit` is minus the sum of `inPeriod` over EVERY income and expense account by
 * group; `incomeStatementNetProfit` is the income statement's sections added up. They differ only if an account is in no section.
 * OCI = minus the sum of `inPeriod` over the OCI equity accounts (credit-positive; none in the development chart).
 */
import { Decimal, ZERO } from '../../common/money';
import { isOci } from '../../finance/figures/account-classes';
import { buildIncomeStatement } from './income-statement';
import { toAccountLike } from './statement-roles';
import { figuresOf, indexFigures, isNegligible, profitOf, type AccountFigures, type AccountMeta, type StatementSection } from './statement-types';

export interface ComprehensiveIncomeTotals {
  revenue: Decimal;
  /** Positive when costs exceed other income (the printed line is negative). */
  expensesNetOfOtherIncome: Decimal;
  /** Net profit by group: all income and expense accounts. */
  netProfit: Decimal;
  /** Net profit of the income statement (its sections added up). */
  incomeStatementNetProfit: Decimal;
  oci: Decimal;
  totalComprehensiveIncome: Decimal;
}

export interface ComprehensiveIncome {
  sections: StatementSection[];
  totals: ComprehensiveIncomeTotals;
}

/** The OCI of the period: minus the sum of `inPeriod` over equity accounts carrying the OCI flag. */
export function ociOfPeriod(accounts: readonly AccountMeta[], figures: readonly AccountFigures[]): Decimal {
  const index = indexFigures(figures);
  let total = ZERO;
  for (const a of accounts) if (!a.isHeader && isOci(toAccountLike(a))) total = total.minus(figuresOf(index, a.id).inPeriod);
  return total;
}

export function buildComprehensiveIncome(accounts: readonly AccountMeta[], figures: readonly AccountFigures[]): ComprehensiveIncome {
  const incomeStatement = buildIncomeStatement(accounts, figures, 'inPeriod');
  const netProfit = profitOf(accounts, figures, 'inPeriod');
  const oci = ociOfPeriod(accounts, figures);
  const { revenue, expensesNetOfOtherIncome } = incomeStatement.totals;

  return {
    sections: [
      {
        title: 'Profit or loss',
        lines: [
          { key: 'ci:revenue', label: 'Revenue', depth: 1, amount: revenue },
          { key: 'ci:costs', label: 'Expenses net of other income', depth: 1, amount: expensesNetOfOtherIncome.negated() },
          { key: 'ci:profit', label: 'Net profit for the period', depth: 0, amount: netProfit, isSubtotal: true },
        ],
      },
      {
        title: 'Other comprehensive income',
        lines: [
          {
            key: 'ci:oci',
            label: 'Items that will not be reclassified to profit or loss',
            depth: 1,
            amount: oci,
            ...(isNegligible(oci) ? { note: 'None this period: exchange differences go to profit or loss' } : {}),
          },
          { key: 'ci:total', label: 'Total comprehensive income', depth: 0, amount: netProfit.plus(oci), isTotal: true },
        ],
      },
    ],
    totals: {
      revenue,
      expensesNetOfOtherIncome,
      netProfit,
      incomeStatementNetProfit: incomeStatement.totals.netProfit,
      oci,
      totalComprehensiveIncome: netProfit.plus(oci),
    },
  };
}
