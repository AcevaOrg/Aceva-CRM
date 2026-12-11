/**
 * Income statement (Module 10, design 4.5, rule R7). Pure: no Nest, no Prisma, no database.
 *
 * Signature (open in the design, chosen here): `buildIncomeStatement(accounts, figures, basis = 'inPeriod')`. The basis names the
 * figure that is read: `inPeriod` for the statement of the range, `fyToDate` for the profit of the finance year to date (the left
 * side of check 2). The same function serves the compare column: the caller passes the previous period's figures.
 *
 * Value of a line = the figure times the natural sign (income positive, expense positive). Printed: revenue and income positive,
 * costs negative, every subtotal the sum of the lines above it. Sections:
 *   Revenue                 income accounts with role `revenue` (a null role counts here)
 *   Operating expenses      expense roles `expense`, `depreciation` (a null role counts here)
 *   Other income and costs  income roles `other_income`, `fx`; expense roles `finance_cost`, `fx`
 * Lines: Total revenue; Total operating expenses (negative); Operating profit = revenue minus operating expenses;
 * Net profit for the period = operating profit plus other income and costs. Zero lines are left out, header accounts are skipped.
 */
import { Decimal, ZERO } from '../../common/money';
import { naturalSign } from '../../finance/figures/account-classes';
import { incomeSection, type IncomeSection } from './statement-roles';
import { byCode, figuresOf, indexFigures, isNegligible, isProfitAndLoss, type AccountFigures, type AccountMeta, type StatementLine, type StatementSection } from './statement-types';

/** Which figure of `AccountFigures` the statement reads. */
export type IncomeBasis = 'inPeriod' | 'fyToDate';

export interface IncomeStatementTotals {
  revenue: Decimal;
  /** The operating expenses as a positive number (the printed line is negative). */
  operatingExpenses: Decimal;
  operatingProfit: Decimal;
  /** Income lines of the third section (exchange gain, other income). */
  otherIncome: Decimal;
  /** Cost lines of the third section (finance costs, exchange loss), as a positive number. */
  otherCosts: Decimal;
  netProfit: Decimal;
  /** Operating expenses plus other costs minus other income (the "Expenses net of other income" of comprehensive income). */
  expensesNetOfOtherIncome: Decimal;
}

export interface IncomeStatement {
  sections: StatementSection[];
  totals: IncomeStatementTotals;
}

interface Item {
  account: AccountMeta;
  value: Decimal;
}

export function buildIncomeStatement(accounts: readonly AccountMeta[], figures: readonly AccountFigures[], basis: IncomeBasis = 'inPeriod'): IncomeStatement {
  const index = indexFigures(figures);
  const bySection: Record<IncomeSection, Item[]> = { revenue: [], operating_expenses: [], other: [] };

  for (const account of [...accounts].sort(byCode)) {
    if (account.isHeader || !isProfitAndLoss(account)) continue;
    const section = incomeSection(account.role, account.group);
    if (section === null) continue;
    bySection[section].push({ account, value: figuresOf(index, account.id)[basis].times(naturalSign(account.group)) });
  }

  const shown = (items: Item[]) => items.filter((i) => !isNegligible(i.value));
  const sum = (items: Item[]) => items.reduce((total, i) => total.plus(i.value), ZERO);
  const line = (i: Item, negate: boolean): StatementLine => ({
    key: `acc:${i.account.id}`,
    accountId: i.account.id,
    code: i.account.code,
    label: i.account.name,
    depth: 1,
    amount: negate ? i.value.negated() : i.value,
  });

  const otherIncome = bySection.other.filter((i) => i.account.group === 'income');
  const otherCosts = bySection.other.filter((i) => i.account.group === 'expense');

  const revenue = sum(bySection.revenue);
  const operatingExpenses = sum(bySection.operating_expenses);
  const operatingProfit = revenue.minus(operatingExpenses);
  const otherIncomeTotal = sum(otherIncome);
  const otherCostsTotal = sum(otherCosts);
  const netProfit = operatingProfit.plus(otherIncomeTotal).minus(otherCostsTotal);

  const sections: StatementSection[] = [
    {
      title: 'Revenue',
      lines: [...shown(bySection.revenue).map((i) => line(i, false)), { key: 'sub:revenue', label: 'Total revenue', depth: 0, amount: revenue, isSubtotal: true }],
    },
    {
      title: 'Operating expenses',
      lines: [
        ...shown(bySection.operating_expenses).map((i) => line(i, true)),
        { key: 'sub:opex', label: 'Total operating expenses', depth: 0, amount: operatingExpenses.negated(), isSubtotal: true },
        { key: 'total:operating', label: 'Operating profit', depth: 0, amount: operatingProfit, isTotal: true },
      ],
    },
    {
      title: 'Other income and costs',
      lines: [
        ...shown(otherIncome).map((i) => line(i, false)),
        ...shown(otherCosts).map((i) => line(i, true)),
        { key: 'total:net', label: 'Net profit for the period', depth: 0, amount: netProfit, isTotal: true },
      ],
    },
  ];

  return {
    sections,
    totals: {
      revenue,
      operatingExpenses,
      operatingProfit,
      otherIncome: otherIncomeTotal,
      otherCosts: otherCostsTotal,
      netProfit,
      expensesNetOfOtherIncome: operatingExpenses.plus(otherCostsTotal).minus(otherIncomeTotal),
    },
  };
}
