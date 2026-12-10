/**
 * All the statements of one window from ONE set of figures (Module 10, design 5.3 step 2). Pure: no Nest, no Prisma, no database.
 *
 * `computeStatementSet(accounts, figures, window)` runs the five builders, the trial balance and the six checks (checks 3 and 4 take
 * the closing cash of the cash flow and the closing equity of the statement of changes in equity). The statements service reads the
 * figures once and calls this; the snapshot consumer and the exporter get the same set the same way, so a stored statement and a live
 * one are built by the same code.
 *
 * Which check a statement carries (design 4.10, contract `FINANCIAL_STATEMENT_CHECK_LABELS`): each statement carries ITS OWN check
 * (balance sheet 1, income 2, cash flow 3, equity 4, comprehensive income 5); the trial balance report carries check 6. The whole set of
 * six is in `StatementSet.checkList`, for the callers that want "every check passes" (the snapshot audit row).
 *
 * Warnings (design 4.10): `unmapped_account` on the five statements; `usd_not_revalued` on the balance sheet and the cash flow only.
 */
import type { FinancialStatementCheckView, FinancialStatementSectionView, FinancialStatementType, FinancialStatementWarningView } from '@aceva/contracts';
import { buildBalanceSheet, type BalanceSheet } from './balance-sheet';
import { buildCashFlow, type CashFlow } from './cash-flow';
import { buildComprehensiveIncome, type ComprehensiveIncome } from './comprehensive-income';
import { buildEquityStatement, type EquityStatement } from './equity-statement';
import { buildIncomeStatement, type IncomeStatement } from './income-statement';
import { statementChecks, listChecks, allChecksPass, unmappedAccountWarnings, usdNotRevaluedWarning, type StatementCheckSet } from './statement-checks';
import type { StatementHashInput } from './statement-hash';
import type { AccountFigures, AccountMeta, CheckedStatement, StatementCheck, StatementSection, StatementWarning, Window } from './statement-types';
import { buildTrialBalance, type TrialBalance } from './trial-balance';
import { checkToView, sectionsToView, warningToView } from './statement-view-map';

/** The check each of the five statements carries. */
export const OWN_CHECK: Readonly<Record<FinancialStatementType, CheckedStatement>> = {
  'balance-sheet': 'balance-sheet',
  income: 'income',
  'cash-flow': 'cash-flow',
  equity: 'equity',
  comprehensive: 'comprehensive',
};

export interface StatementSet {
  window: Window;
  accounts: readonly AccountMeta[];
  figures: readonly AccountFigures[];
  balanceSheet: BalanceSheet;
  income: IncomeStatement;
  cashFlow: CashFlow;
  equity: EquityStatement;
  comprehensive: ComprehensiveIncome;
  trialBalance: TrialBalance;
  /** The six checks by statement. */
  checks: StatementCheckSet;
  /** The six checks in the order 1 to 6. */
  checkList: StatementCheck[];
  /** True when every one of the six holds. */
  allChecksPass: boolean;
}

export function computeStatementSet(accounts: readonly AccountMeta[], figures: readonly AccountFigures[], window: Window): StatementSet {
  const balanceSheet = buildBalanceSheet(accounts, figures, window);
  const income = buildIncomeStatement(accounts, figures, 'inPeriod');
  const cashFlow = buildCashFlow(accounts, figures);
  const equity = buildEquityStatement(accounts, figures);
  const comprehensive = buildComprehensiveIncome(accounts, figures);
  const trialBalance = buildTrialBalance(accounts, figures);
  const checks = statementChecks(accounts, figures, window, { cash: cashFlow.totals.end, equity: equity.totals.end });
  const checkList = listChecks(checks);
  return { window, accounts, figures, balanceSheet, income, cashFlow, equity, comprehensive, trialBalance, checks, checkList, allChecksPass: allChecksPass(checkList) };
}

/** The pure builder sections of one statement. */
export function sectionsOf(set: StatementSet, type: FinancialStatementType): StatementSection[] {
  switch (type) {
    case 'balance-sheet':
      return set.balanceSheet.sections;
    case 'income':
      return set.income.sections;
    case 'cash-flow':
      return set.cashFlow.sections;
    case 'equity':
      return set.equity.sections;
    case 'comprehensive':
      return set.comprehensive.sections;
  }
}

/** The contract sections of one statement (decimal strings), in PKR. */
export function viewSectionsOf(set: StatementSet, type: FinancialStatementType): FinancialStatementSectionView[] {
  return sectionsToView(sectionsOf(set, type));
}

/** The check of one statement as a contract check. */
export function ownCheckView(set: StatementSet, type: FinancialStatementType): FinancialStatementCheckView {
  return checkToView(set.checks[OWN_CHECK[type]]);
}

/**
 * What a snapshot or a final stores and what the content hash covers: type, range, the finance-year start month, the PKR sections and
 * the statement's own check. Warnings and `generatedAt` are not part of it (design 4.15).
 */
export function contentOf(set: StatementSet, type: FinancialStatementType, from: string = set.window.from, to: string = set.window.to): StatementHashInput {
  return { type, from, to, financeYearStartMonth: set.window.fyStartMonth, sections: viewSectionsOf(set, type), checks: [ownCheckView(set, type)] };
}

/**
 * The warnings a statement shows. `revaluedInMonth` is whether the month of `window.to` has a posted revaluation (the caller reads it
 * from the ledger; only the balance sheet and the cash flow need it).
 */
export function warningsOf(set: StatementSet, type: FinancialStatementType, revaluedInMonth: boolean): FinancialStatementWarningView[] {
  const warnings: StatementWarning[] = [...unmappedAccountWarnings(set.accounts, set.figures)];
  if (type === 'balance-sheet' || type === 'cash-flow') {
    const usd = usdNotRevaluedWarning({ to: set.window.to, accounts: set.accounts, figures: set.figures, revaluedInMonth });
    if (usd) warnings.push(usd);
  }
  return warnings.map(warningToView);
}
