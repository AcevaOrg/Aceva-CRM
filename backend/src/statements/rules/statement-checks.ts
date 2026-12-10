/**
 * The six built-in checks and the two warnings of the statements (Module 10, design 4.10, rule R12). Pure: no Nest, no Prisma,
 * no database. Each check compares the same figure reached by two routes; `pass` is EXACT equality in PKR. The labels are
 * the exact words the screen shows.
 *
 *   1 balance sheet       Assets must equal liabilities plus equity
 *   2 income statement    Profit must equal the current-year profit in equity
 *   3 cash flow           Closing cash must equal cash and bank on the balance sheet
 *   4 changes in equity   Closing equity must equal equity on the balance sheet
 *   5 comprehensive       Net profit must match the income statement
 *   6 trial balance       Total debits must equal total credits
 *
 * Checks 1, 2, 4, 5 and 6 are identities of a balanced ledger; check 3 is the one a bad chart breaks, because an account with no
 * role is in no cash-flow bucket (a wrong role stays invisible: design risk 1).
 *
 * Signatures (open in the design, chosen here): each check is its own function taking what it compares. The cash flow and the
 * equity statement are built by a later task (A2b); their closing cash and closing equity come in as `Decimal`s. `statementChecks`
 * builds the other statements itself and returns all six as a keyed set; `listChecks` gives them in the order 1 to 6.
 *
 * Warnings (not blocking by themselves): `unmapped_account` for an account with movements and no role, and `usd_not_revalued`
 * for a balance sheet or cash flow whose month has no posted revaluation while a USD bank account still holds USD. The caller
 * decides which statements show them (the balance sheet and the cash flow show `usd_not_revalued`).
 */
import { Decimal, ZERO } from '../../common/money';
import { buildBalanceSheet, yearProfits, type BalanceSheet } from './balance-sheet';
import { buildComprehensiveIncome, type ComprehensiveIncome } from './comprehensive-income';
import { buildIncomeStatement } from './income-statement';
import { dayLabel, monthLabel } from './statement-labels';
import {
  byCode,
  figuresOf,
  indexFigures,
  isNegligible,
  type AccountFigures,
  type AccountMeta,
  type CheckedStatement,
  type StatementCheck,
  type StatementWarning,
  type Window,
} from './statement-types';
import { buildTrialBalance, type TrialBalance } from './trial-balance';

/** Exact equality in PKR decides `pass`. */
function check(label: string, left: [string, Decimal], right: [string, Decimal]): StatementCheck {
  return { label, left: { label: left[0], amount: left[1] }, right: { label: right[0], amount: right[1] }, pass: left[1].equals(right[1]) };
}

/**
 * Check 1. Left: the sum of the asset-group balances. Right: minus the sum of the liability and equity balances, plus prior-year
 * and current-year profit. Both are read straight from the figures (every account of the group, headers included), not from the
 * builder, so a line the builder drops or double counts shows up.
 */
export function balanceSheetCheck(accounts: readonly AccountMeta[], figures: readonly AccountFigures[]): StatementCheck {
  const index = indexFigures(figures);
  let assets = ZERO;
  let claims = ZERO;
  for (const a of accounts) {
    const upto = figuresOf(index, a.id).uptoTo;
    if (a.group === 'asset') assets = assets.plus(upto);
    else if (a.group === 'liability' || a.group === 'equity') claims = claims.minus(upto);
  }
  const { prior, current } = yearProfits(accounts, figures);
  return check('Assets must equal liabilities plus equity', ['Total assets', assets], ['Liabilities + equity', claims.plus(prior).plus(current)]);
}

/**
 * Check 2. Left: the income statement over `fyStart..to` (its `fyToDate` basis). Right: the balance sheet route, total assets
 * minus liabilities minus the booked equity accounts minus prior-year profit. It protects the finance-year split.
 */
export function incomeProfitCheck(accounts: readonly AccountMeta[], figures: readonly AccountFigures[], window: Window, balanceSheet: BalanceSheet): StatementCheck {
  const yearToDate = buildIncomeStatement(accounts, figures, 'fyToDate').totals.netProfit;
  const { assets, liabilities, bookedEquity, priorYearProfit } = balanceSheet.totals;
  return check(
    'Profit must equal the current-year profit in equity',
    [`Profit from ${dayLabel(window.fyStart)} (income statement)`, yearToDate],
    ['Current-year profit (balance sheet)', assets.minus(liabilities).minus(bookedEquity).minus(priorYearProfit)],
  );
}

/** Check 3. `closingCash` is the closing cash of the cash-flow statement. It fails when a non-cash account has no role. */
export function closingCashCheck(closingCash: Decimal, balanceSheet: BalanceSheet): StatementCheck {
  return check('Closing cash must equal cash and bank on the balance sheet', ['Closing cash (cash flow)', closingCash], ['Cash and bank (balance sheet)', balanceSheet.totals.cash]);
}

/** Check 4. `closingEquity` is the closing equity of the statement of changes in equity. */
export function closingEquityCheck(closingEquity: Decimal, balanceSheet: BalanceSheet): StatementCheck {
  return check('Closing equity must equal equity on the balance sheet', ['Closing equity (this statement)', closingEquity], ['Total equity (balance sheet)', balanceSheet.totals.equity]);
}

/** Check 5. Left: net profit by group (every income and expense account). Right: the income statement's sections added up. */
export function netProfitCheck(comprehensive: ComprehensiveIncome): StatementCheck {
  const { netProfit, incomeStatementNetProfit } = comprehensive.totals;
  return check('Net profit must match the income statement', ['Net profit (this statement)', netProfit], ['Net profit (income statement)', incomeStatementNetProfit]);
}

/** Check 6. */
export function trialBalanceCheck(trialBalance: TrialBalance): StatementCheck {
  return check('Total debits must equal total credits', ['Total debits', trialBalance.totalDebit], ['Total credits', trialBalance.totalCredit]);
}

/** The six checks, one per statement. */
export type StatementCheckSet = Record<CheckedStatement, StatementCheck>;

/** The checks in the order of the design table, 1 to 6. */
export function listChecks(set: StatementCheckSet): StatementCheck[] {
  return [set['balance-sheet'], set.income, set['cash-flow'], set.equity, set.comprehensive, set['trial-balance']];
}

/** True when every check holds (the rule that lets "Mark final" through, with closed months). */
export function allChecksPass(checks: readonly StatementCheck[]): boolean {
  return checks.every((c) => c.pass);
}

/**
 * All six checks for one window. `closing` carries the two figures only the cash-flow statement and the statement of changes in
 * equity can supply: the closing cash and the closing equity.
 */
export function statementChecks(
  accounts: readonly AccountMeta[],
  figures: readonly AccountFigures[],
  window: Window,
  closing: { cash: Decimal; equity: Decimal },
): StatementCheckSet {
  const balanceSheet = buildBalanceSheet(accounts, figures, window);
  return {
    'balance-sheet': balanceSheetCheck(accounts, figures),
    income: incomeProfitCheck(accounts, figures, window, balanceSheet),
    'cash-flow': closingCashCheck(closing.cash, balanceSheet),
    equity: closingEquityCheck(closing.equity, balanceSheet),
    comprehensive: netProfitCheck(buildComprehensiveIncome(accounts, figures)),
    'trial-balance': trialBalanceCheck(buildTrialBalance(accounts, figures)),
  };
}

/* ------------------------------------------------------------------ warnings */

/**
 * `unmapped_account`: a non-header account with a non-zero `inPeriod` or `uptoTo` and no statement role. Message example:
 * "2500 Loans has movements but no statement role". Ordered by code.
 */
export function unmappedAccountWarnings(accounts: readonly AccountMeta[], figures: readonly AccountFigures[]): StatementWarning[] {
  const index = indexFigures(figures);
  return [...accounts]
    .sort(byCode)
    .filter((a) => {
      if (a.isHeader || a.role !== null) return false;
      const f = figuresOf(index, a.id);
      return !isNegligible(f.inPeriod) || !isNegligible(f.uptoTo);
    })
    .map((a) => ({ code: 'unmapped_account' as const, message: `${a.code} ${a.name} has movements but no statement role`, accountId: a.id }));
}

/**
 * `usd_not_revalued`: the month of `to` has no posted revaluation (`revaluedInMonth` is false) while a USD bank account holds a
 * non-zero USD balance. Message example: "USD balances were not revalued in November 2026". Null when nothing is wrong.
 */
export function usdNotRevaluedWarning(args: {
  to: string;
  accounts: readonly AccountMeta[];
  figures: readonly AccountFigures[];
  revaluedInMonth: boolean;
}): StatementWarning | null {
  if (args.revaluedInMonth) return null;
  const index = indexFigures(args.figures);
  const holdsUsd = args.accounts.some((a) => {
    if (a.isHeader || !a.isBank || a.currency !== 'USD') return false;
    const foreign = figuresOf(index, a.id).foreign;
    return foreign !== null && !foreign.isZero();
  });
  return holdsUsd ? { code: 'usd_not_revalued', message: `USD balances were not revalued in ${monthLabel(args.to.slice(0, 7))}` } : null;
}
