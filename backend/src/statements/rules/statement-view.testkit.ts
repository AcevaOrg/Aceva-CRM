/**
 * TEST KIT (never imported by production code): turns the golden builders' output into the contract views (decimal strings) that
 * the support rules of task A2c work on: compare, display currency, hash, export. A later task writes the real mapper.
 */
import type { FinancialStatementCheckView, FinancialStatementLineView, FinancialStatementSectionView, FinancialStatementView } from '@aceva/contracts';
import { money } from '../../common/money';
import { buildBalanceSheet } from './balance-sheet';
import { buildIncomeStatement } from './income-statement';
import { statementChecks } from './statement-checks';
import { referenceCashFlow, referenceEquity } from './statement-reference.testkit';
import { GOLDEN_ACCOUNTS, type GoldenEntry } from './golden-fixtures';
import { goldenFigures } from './statement-test-helpers.testkit';
import type { AccountMeta, StatementCheck, StatementLine, StatementSection, Window } from './statement-types';

export const lineToView = (l: StatementLine): FinancialStatementLineView => ({
  key: l.key,
  ...(l.accountId === undefined ? {} : { accountId: l.accountId }),
  ...(l.code === undefined ? {} : { code: l.code }),
  label: l.label,
  depth: l.depth,
  amount: l.amount === null ? '' : money(l.amount),
  ...(l.isTotal ? { isTotal: true } : {}),
  ...(l.isSubtotal ? { isSubtotal: true } : {}),
  ...(l.note === undefined ? {} : { note: l.note }),
});

export const sectionsToView = (sections: readonly StatementSection[]): FinancialStatementSectionView[] => sections.map((s) => ({ title: s.title, lines: s.lines.map(lineToView) }));

export const checkToView = (c: StatementCheck): FinancialStatementCheckView => ({
  label: c.label,
  left: { label: c.left.label, amount: money(c.left.amount) },
  right: { label: c.right.label, amount: money(c.right.amount) },
  pass: c.pass,
});

/** A complete PKR view; the caller names what is different. */
export function makeView(over: Partial<FinancialStatementView> & Pick<FinancialStatementView, 'type' | 'from' | 'to'>): FinancialStatementView {
  return {
    currency: 'PKR',
    rate: '1.000000',
    rateDate: null,
    sections: [],
    checks: [],
    warnings: [],
    status: 'draft',
    generatedAt: '2027-01-12T09:05:00.000Z',
    ...over,
  };
}

/** The golden balance sheet or income statement of a window as a PKR view (its own check only, no warnings). */
export function goldenStatementView(
  type: 'balance-sheet' | 'income',
  window: Window,
  options: { accounts?: readonly AccountMeta[]; extra?: readonly GoldenEntry[] } = {},
): FinancialStatementView {
  const accounts = options.accounts ?? GOLDEN_ACCOUNTS;
  const figures = goldenFigures(window, options.extra ?? [], accounts);
  const set = statementChecks(accounts, figures, window, { cash: referenceCashFlow(accounts, figures).end, equity: referenceEquity(accounts, figures).end });
  const built = type === 'balance-sheet' ? buildBalanceSheet(accounts, figures, window) : buildIncomeStatement(accounts, figures);
  return makeView({
    type,
    from: window.from,
    to: window.to,
    sections: sectionsToView(built.sections),
    checks: [checkToView(type === 'balance-sheet' ? set['balance-sheet'] : set.income)],
  });
}

/** Every line of a view, flattened. */
export const allLines = (view: Pick<FinancialStatementView, 'sections'>): FinancialStatementLineView[] => view.sections.flatMap((s) => s.lines);

/** The line with this label (the first), or an error so a typo in a test is loud. */
export function lineNamed<L extends { label: string }>(lines: readonly L[], label: string): L {
  const found = lines.find((l) => l.label === label);
  if (!found) throw new Error(`No line "${label}" (have ${lines.map((l) => l.label).join(' | ')})`);
  return found;
}
