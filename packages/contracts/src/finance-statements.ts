import { z } from 'zod';
import { daySchema, decisionReasonSchema } from './shared';

/**
 * The financial statements the Finance Manager prepares by hand (docs/FINANCE-MODULE.md): cash flow, income, changes in equity
 * and balance sheet. The system never adds or classifies a line; it only adds up what was entered. The server and the website
 * use the same `computeFinanceStatement` below, so the figures on screen and the figures kept are one calculation.
 *
 * Every name here starts with `FinanceStatement` / `financeStatement` so it cannot clash with the statements computed from the
 * books (statements.ts).
 */

export const FINANCE_STATEMENT_TYPES = ['cash-flow', 'income', 'equity', 'balance-sheet'] as const;
export const financeStatementTypeSchema = z.enum(FINANCE_STATEMENT_TYPES);
export type FinanceStatementType = z.infer<typeof financeStatementTypeSchema>;

export const FINANCE_STATEMENT_TITLES: Record<FinanceStatementType, string> = {
  'cash-flow': 'Cash Flow Statement',
  income: 'Income Statement',
  equity: 'Statement of Changes in Equity',
  'balance-sheet': 'Balance Sheet',
};

export interface FinanceStatementSection {
  key: string;
  label: string;
  /** The part of the statement the section adds into. */
  group: string;
}

export const FINANCE_STATEMENT_SECTIONS: Record<FinanceStatementType, FinanceStatementSection[]> = {
  'cash-flow': [
    { key: 'inflow', label: 'Cash inflows', group: 'inflows' },
    { key: 'outflow', label: 'Cash outflows', group: 'outflows' },
  ],
  income: [
    { key: 'revenue', label: 'Revenue', group: 'revenue' },
    { key: 'other_income', label: 'Other income', group: 'revenue' },
    { key: 'operating_expense', label: 'Operating expenses', group: 'expenses' },
    { key: 'administrative_expense', label: 'Administrative expenses', group: 'expenses' },
    { key: 'salaries_wages', label: 'Salaries and wages', group: 'expenses' },
    { key: 'software_technology', label: 'Software and technology', group: 'expenses' },
    { key: 'marketing', label: 'Marketing', group: 'expenses' },
    { key: 'other_expense', label: 'Other expenses', group: 'expenses' },
  ],
  equity: [
    { key: 'opening_equity', label: 'Opening equity', group: 'opening' },
    { key: 'capital_contribution', label: 'Capital contributions', group: 'additions' },
    { key: 'additional_investment', label: 'Additional investments', group: 'additions' },
    { key: 'net_profit', label: 'Net profit or loss (a loss as a minus figure)', group: 'profit' },
    { key: 'retained_earnings', label: 'Retained earnings', group: 'additions' },
    { key: 'other_adjustment', label: 'Other equity adjustments', group: 'additions' },
    { key: 'withdrawal', label: 'Withdrawals and distributions', group: 'withdrawals' },
  ],
  'balance-sheet': [
    { key: 'current_asset', label: 'Current assets', group: 'assets' },
    { key: 'cash_equivalents', label: 'Cash and cash equivalents', group: 'assets' },
    { key: 'accounts_receivable', label: 'Accounts receivable', group: 'assets' },
    { key: 'other_receivable', label: 'Other receivables', group: 'assets' },
    { key: 'non_current_asset', label: 'Non-current assets', group: 'assets' },
    { key: 'other_asset', label: 'Other assets', group: 'assets' },
    { key: 'current_liability', label: 'Current liabilities', group: 'liabilities' },
    { key: 'accounts_payable', label: 'Accounts payable', group: 'liabilities' },
    { key: 'outstanding_expense', label: 'Outstanding expenses', group: 'liabilities' },
    { key: 'other_payable', label: 'Other payables', group: 'liabilities' },
    { key: 'non_current_liability', label: 'Non-current liabilities', group: 'liabilities' },
    { key: 'other_liability', label: 'Other liabilities', group: 'liabilities' },
    { key: 'share_capital', label: "Owner's equity / share capital", group: 'equity' },
    { key: 'retained_earnings', label: 'Retained earnings', group: 'equity' },
    { key: 'current_profit', label: 'Current period profit or loss', group: 'equity' },
    { key: 'other_equity', label: 'Other equity accounts', group: 'equity' },
  ],
};

/** A signed amount with up to two decimals. */
export const financeStatementAmountSchema = z
  .string()
  .trim()
  .regex(/^-?\d{1,11}(\.\d{1,2})?$/, 'An amount looks like 1500, 1500.50 or -200');

export const financeStatementLineSchema = z
  .object({
    section: z.string().trim().min(1).max(40),
    title: z.string().trim().min(1, 'Give every line a title').max(200),
    amount: financeStatementAmountSchema,
    note: z.string().trim().max(300).optional(),
    accountId: z.uuid().nullable().optional(),
    journalLineId: z.uuid().nullable().optional(),
  })
  .strict();
export type FinanceStatementLineInput = z.infer<typeof financeStatementLineSchema>;

const body = {
  title: z.string().trim().min(1).max(200),
  from: daySchema,
  to: daySchema,
  notes: z.string().trim().max(2000).optional(),
  lines: z.array(financeStatementLineSchema).max(500),
};

export const createFinanceStatementSchema = z
  .object({ type: financeStatementTypeSchema, ...body })
  .strict()
  .refine((v) => v.to >= v.from, { message: 'The period cannot end before it starts', path: ['to'] });
export type CreateFinanceStatementInput = z.infer<typeof createFinanceStatementSchema>;

/** PUT: the whole draft as it should now read. `version` is the one that was opened. */
export const updateFinanceStatementSchema = z
  .object({ version: z.number().int().min(1), ...body })
  .strict()
  .refine((v) => v.to >= v.from, { message: 'The period cannot end before it starts', path: ['to'] });
export type UpdateFinanceStatementInput = z.infer<typeof updateFinanceStatementSchema>;

export const reopenFinanceStatementSchema = z.object({ reason: decisionReasonSchema }).strict();
export const financeStatementListQuerySchema = z.object({ type: financeStatementTypeSchema.optional() });
export const financeStatementReferenceQuerySchema = z.object({ from: daySchema, to: daySchema });
export const financeInsightsViewSchema = z.enum(['month', 'quarter', 'year']);
export type FinanceInsightsViewKind = z.infer<typeof financeInsightsViewSchema>;
export const financeInsightsQuerySchema = z.object({ view: financeInsightsViewSchema.optional() });

export interface FinanceStatementTotals {
  /** Total of each section that has lines, by section key. */
  sections: Record<string, string>;
  /** Total of each group: inflows, outflows / revenue, expenses / opening, additions, profit, withdrawals / assets, liabilities, equity. */
  groups: Record<string, string>;
  /** The statement's own figures: netCashFlow / netProfit / closingEquity / liabilitiesAndEquity and difference. */
  results: Record<string, string>;
  /** Balance sheet only: assets equal liabilities plus equity. Null for the other statements. */
  balanced: boolean | null;
}

const paisa = (amount: string): number => {
  const [whole, part = ''] = amount.trim().replace(/^-/, '').split('.');
  const value = Number(whole || 0) * 100 + Number((part + '00').slice(0, 2));
  return amount.trim().startsWith('-') ? -value : value;
};

const rupees = (value: number): string => {
  const abs = Math.abs(value);
  return `${value < 0 ? '-' : ''}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
};

/** Adds up a statement. Works in paisa, so no amount is ever rounded. A line in an unknown section is ignored. */
export function computeFinanceStatement(type: FinanceStatementType, lines: ReadonlyArray<{ section: string; amount: string }>): FinanceStatementTotals {
  const sectionSums = new Map<string, number>();
  const groupSums = new Map<string, number>();
  const sections = new Map(FINANCE_STATEMENT_SECTIONS[type].map((s) => [s.key, s.group]));
  for (const line of lines) {
    const group = sections.get(line.section);
    if (!group || !/^-?\d+(\.\d{1,2})?$/.test(line.amount.trim())) continue;
    const value = paisa(line.amount);
    sectionSums.set(line.section, (sectionSums.get(line.section) ?? 0) + value);
    groupSums.set(group, (groupSums.get(group) ?? 0) + value);
  }
  const group = (key: string) => groupSums.get(key) ?? 0;
  const results: Record<string, number> = {};
  let balanced: boolean | null = null;
  if (type === 'cash-flow') results.netCashFlow = group('inflows') - group('outflows');
  if (type === 'income') results.netProfit = group('revenue') - group('expenses');
  if (type === 'equity') results.closingEquity = group('opening') + group('additions') + group('profit') - group('withdrawals');
  if (type === 'balance-sheet') {
    results.liabilitiesAndEquity = group('liabilities') + group('equity');
    results.difference = group('assets') - results.liabilitiesAndEquity;
    balanced = results.difference === 0;
  }
  const groupKeys = [...new Set(FINANCE_STATEMENT_SECTIONS[type].map((s) => s.group))];
  return {
    sections: Object.fromEntries([...sectionSums].map(([k, v]) => [k, rupees(v)])),
    groups: Object.fromEntries(groupKeys.map((k) => [k, rupees(group(k))])),
    results: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, rupees(v)])),
    balanced,
  };
}

export interface FinanceStatementLineView {
  id: string;
  section: string;
  title: string;
  amount: string;
  note: string | null;
  accountId: string | null;
  accountCode: string | null;
  journalLineId: string | null;
  entryNumber: string | null;
}

export interface FinanceStatementSummaryView {
  id: string;
  type: FinanceStatementType;
  title: string;
  from: string;
  to: string;
  status: 'draft' | 'final';
  totals: FinanceStatementTotals;
  updatedByEmpId: string | null;
  updatedAt: string;
  finalizedByEmpId: string | null;
  finalizedAt: string | null;
}

export interface FinanceStatementHistoryView {
  at: string;
  action: string;
  byEmpId: string | null;
  note: string | null;
}

export interface FinanceStatementView extends FinanceStatementSummaryView {
  notes: string | null;
  version: number;
  lines: FinanceStatementLineView[];
  createdByEmpId: string | null;
  createdAt: string;
  history: FinanceStatementHistoryView[];
}

/** What the general ledger holds for a period, shown beside a statement so lines can be picked from it. */
export interface FinanceStatementReferenceView {
  from: string;
  to: string;
  accounts: Array<{
    accountId: string;
    code: string;
    name: string;
    group: 'asset' | 'liability' | 'equity' | 'income' | 'expense';
    /** Posted in the period, in PKR. */
    debit: string;
    credit: string;
    /** The change in the period, positive in the account's natural direction. */
    movement: string;
    /** The balance at the end of the period, positive in the account's natural direction. */
    balance: string;
  }>;
  lines: Array<{
    journalLineId: string;
    entryId: string;
    entryNumber: string;
    date: string;
    description: string;
    accountId: string;
    accountCode: string;
    accountName: string;
    debit: string;
    credit: string;
  }>;
  /** More posted lines exist than are listed. */
  truncated: boolean;
}

export interface FinanceInsightsBucket {
  key: string;
  label: string;
  from: string;
  to: string;
  income: { revenue: string; expenses: string; netProfit: string } | null;
  cashFlow: { inflows: string; outflows: string; netCashFlow: string } | null;
  /** The balance sheet at the latest date in the bucket. */
  position: { assets: string; liabilities: string; equity: string; asOf: string; balanced: boolean } | null;
  equity: { closingEquity: string; asOf: string } | null;
  /** Statements that cover only part of the period were added up (for example two months of a quarter). */
  partial: string[];
}

export interface FinanceInsightsView {
  view: FinanceInsightsViewKind;
  /** Oldest first. */
  buckets: FinanceInsightsBucket[];
  finalStatements: number;
  draftStatements: number;
}
