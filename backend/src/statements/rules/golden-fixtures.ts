/**
 * The golden fixtures of Module 10 (design 4.19): the 18 hand-worked entries, the accounts and windows they live in, and every
 * figure the design expects from them. Plain data, no Nest, no Prisma, no database. Used by the pure tests of A2a (this task),
 * A2b (cash flow and equity statement), A2c (compare, USD, status, hash, reports, exports) and by the database tests, which post
 * the same entries through the API and compare the statements with the constants below.
 *
 * Conventions: amounts are decimal strings with two decimals (the API form), negative with a leading minus; a line shows the
 * natural-sign value (a credit-positive account is positive, an expense is negative on the income statement). Dates are
 * 'YYYY-MM-DD'. The finance year starts in July. Account ids are `acc-<code>`.
 *
 * Where the design's own text is loose, the choice made here is written next to the constant:
 *   - Expected CASH-FLOW and EQUITY-STATEMENT figures are keyed by account CODE and by role of the line, not by label, because
 *     the design writes the same kind of label two ways ("Increase in accounts receivable" but "Purchase of Computers and
 *     equipment"). Labels belong to A2b.
 *   - The change-percent strings are printed with an ASCII minus exactly as the design prints them; the design text asks for "a real
 *     minus sign" (U+2212). A2c decides which one the function returns; compare the digits.
 *   - 3500 (the OCI reserve of the add-on) carries the role `other_equity` and the flag `isOci`; the design names the flag only.
 *
 * Related testkits (test folder only): `figures-from-lines.testkit.ts` turns these entries into figures and proves the hand
 * tables below; `statement-reference.testkit.ts` is an independent reference for the cash-flow and equity closing figures.
 */
import { dec } from '../../common/money';
import type { StatementRole } from './statement-roles';
import type { AccountFigures, AccountMeta, Window } from './statement-types';

/* ------------------------------------------------------------------ accounts */

interface AccountRow {
  code: string;
  name: string;
  group: AccountMeta['group'];
  role: StatementRole | null;
  isBank?: boolean;
  isOci?: boolean;
  currency?: 'PKR' | 'USD';
}

const row = (r: AccountRow): AccountMeta => ({
  id: `acc-${r.code}`,
  code: r.code,
  name: r.name,
  group: r.group,
  role: r.role,
  isOci: r.isOci ?? false,
  isBank: r.isBank ?? false,
  parentId: null,
  isHeader: false,
  currency: r.currency ?? 'PKR',
});

/** The 17 accounts of the development chart (`prisma/seed-cycle3.ts`), with the roles of design 3.2. */
export const GOLDEN_DEV_ACCOUNTS: readonly AccountMeta[] = [
  row({ code: '1100', name: 'Bank: PKR current account (development)', group: 'asset', role: 'cash', isBank: true }),
  row({ code: '1110', name: 'Bank: USD account (development)', group: 'asset', role: 'cash', isBank: true, currency: 'USD' }),
  row({ code: '1200', name: 'Accounts receivable', group: 'asset', role: 'receivable' }),
  row({ code: '1300', name: 'Employee advances', group: 'asset', role: 'prepayment' }),
  row({ code: '2100', name: 'Accounts payable', group: 'liability', role: 'payable' }),
  row({ code: '2200', name: 'Salary payable', group: 'liability', role: 'salary_payable' }),
  row({ code: '2300', name: 'Income tax payable', group: 'liability', role: 'tax_payable' }),
  row({ code: '2400', name: 'Other payroll deductions (accountant to confirm)', group: 'liability', role: 'accrued' }),
  row({ code: '2500', name: 'Loans', group: 'liability', role: 'loan' }),
  row({ code: '3100', name: 'Share capital', group: 'equity', role: 'share_capital' }),
  row({ code: '3200', name: 'Owner capital', group: 'equity', role: 'share_capital' }),
  row({ code: '3300', name: 'Retained earnings', group: 'equity', role: 'retained_earnings' }),
  row({ code: '4100', name: 'Service income', group: 'income', role: 'revenue' }),
  row({ code: '4900', name: 'Exchange gain or loss', group: 'income', role: 'fx' }),
  row({ code: '5100', name: 'Salary expense', group: 'expense', role: 'expense' }),
  row({ code: '5200', name: 'Office expenses', group: 'expense', role: 'expense' }),
  row({ code: '5300', name: 'Software and subscriptions', group: 'expense', role: 'expense' }),
];

/** The five accounts the golden test creates through `POST /accounts` with an explicit role (design 4.19). */
export const GOLDEN_CREATED_ACCOUNTS: readonly AccountMeta[] = [
  row({ code: '1500', name: 'Computers and equipment', group: 'asset', role: 'fixed_asset' }),
  row({ code: '1590', name: 'Accumulated depreciation', group: 'asset', role: 'accumulated_depreciation' }),
  row({ code: '3400', name: 'Dividends', group: 'equity', role: 'dividends' }),
  row({ code: '5800', name: 'Depreciation', group: 'expense', role: 'depreciation' }),
  row({ code: '5860', name: 'Finance costs (loan interest)', group: 'expense', role: 'finance_cost' }),
];

/** The base chart of the golden set: the development accounts and the five created ones, ordered by code. */
export const GOLDEN_ACCOUNTS: readonly AccountMeta[] = [...GOLDEN_DEV_ACCOUNTS, ...GOLDEN_CREATED_ACCOUNTS].sort((a, b) => a.code.localeCompare(b.code));

/** The OCI add-on account (G17): an equity account with the OCI flag. */
export const GOLDEN_OCI_ACCOUNT: AccountMeta = row({ code: '3500', name: 'Other comprehensive income reserve', group: 'equity', role: 'other_equity', isOci: true });

/** The base chart plus the OCI reserve (for the add-on tests). */
export const GOLDEN_ACCOUNTS_WITH_OCI: readonly AccountMeta[] = [...GOLDEN_ACCOUNTS, GOLDEN_OCI_ACCOUNT].sort((a, b) => a.code.localeCompare(b.code));

/** The finance projects the golden entries use (created through `POST /finance-projects`). */
export const GOLDEN_PROJECTS = ['P1', 'P2'] as const;

/* ------------------------------------------------------------------ entries */

export type GoldenSource = 'manual' | 'payroll' | 'revaluation';

export interface GoldenLine {
  code: string;
  /** Base PKR debit or credit (one of them). */
  debit?: string;
  credit?: string;
  /** The USD amount of a line of a USD-currency entry (positive; the side is the side of the PKR amount). */
  usd?: string;
}

export interface GoldenEntry {
  id: string;
  date: string;
  source: GoldenSource;
  description: string;
  project?: (typeof GOLDEN_PROJECTS)[number];
  /** G4: the entry is in USD at this rate (PKR per USD). */
  usdRate?: string;
  /** G12 and G18: save this rate first, then `POST /periods/<month>/revalue`. */
  rateToSave?: { date: string; rate: string };
  /** The id of the entry this one reverses. */
  reverses?: string;
  lines: GoldenLine[];
}

/** G1 to G16 and G18: the base set (17 entries), in the order of the design table (G18 closes August after G16). */
export const GOLDEN_ENTRIES: readonly GoldenEntry[] = [
  { id: 'G1', date: '2026-06-15', source: 'manual', description: 'Profit of the previous finance year', lines: [{ code: '1100', debit: '100000.00' }, { code: '4100', credit: '100000.00' }] },
  {
    id: 'G2',
    date: '2026-06-30',
    source: 'manual',
    description: 'Opening balances',
    lines: [{ code: '1100', debit: '1000000.00' }, { code: '1500', debit: '300000.00' }, { code: '3100', credit: '1000000.00' }, { code: '3300', credit: '300000.00' }],
  },
  { id: 'G3', date: '2026-07-05', source: 'manual', project: 'P1', description: 'Invoice, project P1', lines: [{ code: '1200', debit: '400000.00' }, { code: '4100', credit: '400000.00' }] },
  {
    id: 'G4',
    date: '2026-07-10',
    source: 'manual',
    project: 'P2',
    usdRate: '278',
    description: 'USD service income, project P2',
    lines: [{ code: '1110', debit: '278000.00', usd: '1000.00' }, { code: '4100', credit: '278000.00', usd: '1000.00' }],
  },
  { id: 'G5', date: '2026-07-12', source: 'manual', description: 'Client payment', lines: [{ code: '1100', debit: '250000.00' }, { code: '1200', credit: '250000.00' }] },
  { id: 'G6', date: '2026-07-15', source: 'manual', project: 'P1', description: 'Office expenses on credit, project P1', lines: [{ code: '5200', debit: '60000.00' }, { code: '2100', credit: '60000.00' }] },
  {
    id: 'G7',
    date: '2026-07-20',
    source: 'payroll',
    description: 'Payroll',
    lines: [{ code: '5100', debit: '200000.00' }, { code: '2300', credit: '10000.00' }, { code: '2200', credit: '190000.00' }],
  },
  { id: 'G8', date: '2026-07-25', source: 'manual', description: 'Salaries paid', lines: [{ code: '2200', debit: '190000.00' }, { code: '1100', credit: '190000.00' }] },
  { id: 'G9', date: '2026-07-28', source: 'manual', description: 'Loan received', lines: [{ code: '1100', debit: '500000.00' }, { code: '2500', credit: '500000.00' }] },
  { id: 'G10', date: '2026-07-30', source: 'manual', description: 'Computers bought', lines: [{ code: '1500', debit: '150000.00' }, { code: '1100', credit: '150000.00' }] },
  { id: 'G11', date: '2026-07-31', source: 'manual', description: 'Depreciation for July', lines: [{ code: '5800', debit: '7500.00' }, { code: '1590', credit: '7500.00' }] },
  {
    id: 'G12',
    date: '2026-07-31',
    source: 'revaluation',
    rateToSave: { date: '2026-07-31', rate: '280.50' },
    description: 'Revaluation of the USD bank account at 280.50',
    lines: [{ code: '1110', debit: '2500.00' }, { code: '4900', credit: '2500.00' }],
  },
  { id: 'G13', date: '2026-08-03', source: 'manual', description: 'Supplier paid', lines: [{ code: '2100', debit: '60000.00' }, { code: '1100', credit: '60000.00' }] },
  { id: 'G14', date: '2026-08-10', source: 'manual', description: 'Loan interest paid', lines: [{ code: '5860', debit: '5000.00' }, { code: '1100', credit: '5000.00' }] },
  { id: 'G15', date: '2026-08-15', source: 'manual', description: 'Dividends paid', lines: [{ code: '3400', debit: '50000.00' }, { code: '1100', credit: '50000.00' }] },
  { id: 'G16', date: '2026-08-20', source: 'manual', description: 'Share capital issued', lines: [{ code: '1100', debit: '200000.00' }, { code: '3100', credit: '200000.00' }] },
  {
    id: 'G18',
    date: '2026-08-31',
    source: 'revaluation',
    rateToSave: { date: '2026-08-31', rate: '281.00' },
    description: 'Revaluation of the USD bank account at 281.00',
    lines: [{ code: '1110', debit: '500.00' }, { code: '4900', credit: '500.00' }],
  },
];

/** G17 (add-on, not in the base set): a revaluation of the equipment booked straight to the OCI reserve (3500, `isOci`). */
export const GOLDEN_OCI_ENTRY: GoldenEntry = {
  id: 'G17',
  date: '2026-08-25',
  source: 'manual',
  description: 'Equipment revaluation surplus',
  lines: [{ code: '1500', debit: '20000.00' }, { code: '3500', credit: '20000.00' }],
};

/** The 18 hand-worked entries of design 4.19 (the base 17 and the add-on G17), by id order of the design table. */
export const GOLDEN_ALL_ENTRIES: readonly GoldenEntry[] = [...GOLDEN_ENTRIES.slice(0, 16), GOLDEN_OCI_ENTRY, GOLDEN_ENTRIES[16]];

/** The entry that must never count while it is a draft, pending or rejected: Dr 5200 / Cr 1100 9,999.00 on 2026-08-12. */
export const GOLDEN_UNPOSTED_ENTRY: GoldenEntry = {
  id: 'X1',
  date: '2026-08-12',
  source: 'manual',
  description: 'Entry that is not posted (draft, pending or rejected)',
  lines: [{ code: '5200', debit: '9999.00' }, { code: '1100', credit: '9999.00' }],
};

/** The reversal of G6, posted on 2026-07-16 (it moves the correction into July). */
export const GOLDEN_G6_REVERSAL: GoldenEntry = {
  id: 'G6R',
  date: '2026-07-16',
  source: 'manual',
  reverses: 'G6',
  project: 'P1',
  description: 'Reversal of G6',
  lines: [{ code: '2100', debit: '60000.00' }, { code: '5200', credit: '60000.00' }],
};

/** The separate "mark final" dataset (no USD), September and October 2026, both months closed. */
export const MARK_FINAL_ENTRIES: readonly GoldenEntry[] = [
  { id: 'M1', date: '2026-09-02', source: 'manual', description: 'Share capital', lines: [{ code: '1100', debit: '500000.00' }, { code: '3100', credit: '500000.00' }] },
  { id: 'M2', date: '2026-09-20', source: 'payroll', description: 'Payroll September', lines: [{ code: '5100', debit: '30000.00' }, { code: '2200', credit: '30000.00' }] },
  { id: 'M3', date: '2026-10-05', source: 'manual', description: 'Service income', lines: [{ code: '1100', debit: '100000.00' }, { code: '4100', credit: '100000.00' }] },
  { id: 'M4', date: '2026-10-20', source: 'payroll', description: 'Payroll October', lines: [{ code: '5100', debit: '30000.00' }, { code: '2200', credit: '30000.00' }] },
];

/* ------------------------------------------------------------------ windows */

const FY_START_MONTH = 7;

export const GOLDEN_FINANCE_YEAR_START_MONTH = FY_START_MONTH;

export const GOLDEN_WINDOWS = {
  /** 1 Jul to 31 Aug 2026: the main window (fixture F1). */
  julAug: { from: '2026-07-01', to: '2026-08-31', fyStart: '2026-07-01', fyStartMonth: FY_START_MONTH },
  /** July alone: the month snapshot. */
  july: { from: '2026-07-01', to: '2026-07-31', fyStart: '2026-07-01', fyStartMonth: FY_START_MONTH },
  /** August alone (for the change of net profit against July). */
  august: { from: '2026-08-01', to: '2026-08-31', fyStart: '2026-07-01', fyStartMonth: FY_START_MONTH },
  /** The previous period of 1 Jul to 31 Aug is 1 May to 30 Jun; the balance sheet compares at 30 Jun, in the OLD finance year. */
  previousOfJulAug: { from: '2026-05-01', to: '2026-06-30', fyStart: '2025-07-01', fyStartMonth: FY_START_MONTH },
  /** September and October 2026 (the mark-final dataset). */
  septOct: { from: '2026-09-01', to: '2026-10-31', fyStart: '2026-07-01', fyStartMonth: FY_START_MONTH },
} satisfies Record<string, Window>;

/* ------------------------------------------------------------------ fixture F1 (hand table of the design) */

type F1Row = readonly [beforeFrom: string, inPeriod: string, uptoTo: string, beforeFy: string, fyToDate: string, fxOnCash: string, foreign: string | null];

const ZERO_ROW: F1Row = ['0.00', '0.00', '0.00', '0.00', '0.00', '0.00', null];

/**
 * Fixture F1: the figures of the base set for the window `julAug`, typed from the design table (not computed). A test proves them
 * against the entries. Accounts with no figure in the table (1300, 2400, 3200, 5300) have no posted line.
 */
export const GOLDEN_F1_TABLE: Readonly<Record<string, F1Row>> = {
  '1100': ['1100000.00', '495000.00', '1595000.00', '1100000.00', '495000.00', '0.00', null],
  '1110': ['0.00', '281000.00', '281000.00', '0.00', '281000.00', '3000.00', '1000.00'],
  '1200': ['0.00', '150000.00', '150000.00', '0.00', '150000.00', '0.00', null],
  '1500': ['300000.00', '150000.00', '450000.00', '300000.00', '150000.00', '0.00', null],
  '1590': ['0.00', '-7500.00', '-7500.00', '0.00', '-7500.00', '0.00', null],
  '2100': ZERO_ROW,
  '2200': ZERO_ROW,
  '2300': ['0.00', '-10000.00', '-10000.00', '0.00', '-10000.00', '0.00', null],
  '2500': ['0.00', '-500000.00', '-500000.00', '0.00', '-500000.00', '0.00', null],
  '3100': ['-1000000.00', '-200000.00', '-1200000.00', '-1000000.00', '-200000.00', '0.00', null],
  '3300': ['-300000.00', '0.00', '-300000.00', '-300000.00', '0.00', '0.00', null],
  '3400': ['0.00', '50000.00', '50000.00', '0.00', '50000.00', '0.00', null],
  '4100': ['-100000.00', '-678000.00', '-778000.00', '-100000.00', '-678000.00', '0.00', null],
  '4900': ['0.00', '-3000.00', '-3000.00', '0.00', '-3000.00', '0.00', null],
  '5100': ['0.00', '200000.00', '200000.00', '0.00', '200000.00', '0.00', null],
  '5200': ['0.00', '60000.00', '60000.00', '0.00', '60000.00', '0.00', null],
  '5800': ['0.00', '7500.00', '7500.00', '0.00', '7500.00', '0.00', null],
  '5860': ['0.00', '5000.00', '5000.00', '0.00', '5000.00', '0.00', null],
};

/** Fixture F1 as `AccountFigures`, ready to hand to a builder (ids are `acc-<code>`). */
export function goldenF1Figures(): AccountFigures[] {
  return Object.entries(GOLDEN_F1_TABLE).map(([code, r]) => ({
    accountId: `acc-${code}`,
    beforeFrom: dec(r[0]),
    inPeriod: dec(r[1]),
    uptoTo: dec(r[2]),
    beforeFy: dec(r[3]),
    fyToDate: dec(r[4]),
    fxOnCash: dec(r[5]),
    foreign: r[6] === null ? null : dec(r[6]),
  }));
}

/* ------------------------------------------------------------------ expected results */

/** A statement line as [label, amount]; the expected lines of a section in order (totals included). */
export type ExpectedLines = ReadonlyArray<readonly [label: string, amount: string]>;

export interface ExpectedBalanceSheet {
  assets: ExpectedLines;
  liabilities: ExpectedLines;
  equity: ExpectedLines;
  /** Notes by account code (USD balance of a USD account). */
  notes: Readonly<Record<string, string>>;
  totals: {
    assets: string;
    liabilities: string;
    equity: string;
    liabilitiesAndEquity: string;
    cash: string;
    priorYearProfit: string;
    currentYearProfit: string;
  };
}

export interface ExpectedIncomeStatement {
  revenue: ExpectedLines;
  operatingExpenses: ExpectedLines;
  other: ExpectedLines;
  totals: { revenue: string; operatingExpenses: string; operatingProfit: string; otherIncome: string; otherCosts: string; netProfit: string; expensesNetOfOtherIncome: string };
}

export interface ExpectedComprehensive {
  profitOrLoss: ExpectedLines;
  oci: ExpectedLines;
  totals: { netProfit: string; oci: string; totalComprehensiveIncome: string };
}

export interface ExpectedTrialBalance {
  /** [code, debit, credit]; the missing side is null. */
  rows: ReadonlyArray<readonly [code: string, debit: string | null, credit: string | null]>;
  totalDebit: string;
  totalCredit: string;
}

/** The cash flow by account code (labels belong to A2b). Amounts are the cash effect (minus the movement of the account). */
export interface ExpectedCashFlow {
  operating: {
    profit: string;
    depreciation: string;
    /** "Less: unrealised exchange gain on cash". */
    fxAdjustment: string;
    /** [code, amount] of every working-capital account that moved (zero lines are left out). */
    workingCapital: ReadonlyArray<readonly [code: string, amount: string]>;
    /** The non-cash OCI line. */
    oci: string;
    net: string;
  };
  investing: { lines: ReadonlyArray<readonly [code: string, amount: string]>; net: string };
  financing: { lines: ReadonlyArray<readonly [code: string, amount: string]>; net: string };
  /** "Effect of exchange rate changes on cash". */
  fxEffect: string;
  netChange: string;
  start: string;
  end: string;
}

export interface ExpectedEquityStatement {
  start: string;
  profit: string;
  oci: string;
  totalComprehensiveIncome: string;
  sharesIssued: string;
  dividends: string;
  /** "Other movements in retained earnings" (a line only when not zero). */
  other: string;
  end: string;
}

export interface ExpectedCheck {
  label: string;
  left: { label: string; amount: string };
  right: { label: string; amount: string };
  pass: boolean;
}

export interface ExpectedSet {
  balanceSheet: ExpectedBalanceSheet;
  income: ExpectedIncomeStatement;
  comprehensive: ExpectedComprehensive;
  trialBalance: ExpectedTrialBalance;
  cashFlow: ExpectedCashFlow;
  equity: ExpectedEquityStatement;
  /** The six checks, 1 to 6. */
  checks: readonly ExpectedCheck[];
}

const CHECK_LABELS = {
  balanceSheet: 'Assets must equal liabilities plus equity',
  income: 'Profit must equal the current-year profit in equity',
  cashFlow: 'Closing cash must equal cash and bank on the balance sheet',
  equity: 'Closing equity must equal equity on the balance sheet',
  comprehensive: 'Net profit must match the income statement',
  trialBalance: 'Total debits must equal total credits',
} as const;

/** The six checks of a window where every check passes; `fyLabel` is the day the finance year started ("1 Jul 2026"). */
function passingChecks(v: { assets: string; liabilitiesAndEquity: string; profit: string; currentYearProfit: string; closingCash: string; cashAndBank: string; closingEquity: string; totalEquity: string; netProfit: string; debits: string; credits: string; fyLabel: string }): ExpectedCheck[] {
  return [
    { label: CHECK_LABELS.balanceSheet, left: { label: 'Total assets', amount: v.assets }, right: { label: 'Liabilities + equity', amount: v.liabilitiesAndEquity }, pass: true },
    {
      label: CHECK_LABELS.income,
      left: { label: `Profit from ${v.fyLabel} (income statement)`, amount: v.profit },
      right: { label: 'Current-year profit (balance sheet)', amount: v.currentYearProfit },
      pass: true,
    },
    { label: CHECK_LABELS.cashFlow, left: { label: 'Closing cash (cash flow)', amount: v.closingCash }, right: { label: 'Cash and bank (balance sheet)', amount: v.cashAndBank }, pass: true },
    { label: CHECK_LABELS.equity, left: { label: 'Closing equity (this statement)', amount: v.closingEquity }, right: { label: 'Total equity (balance sheet)', amount: v.totalEquity }, pass: true },
    { label: CHECK_LABELS.comprehensive, left: { label: 'Net profit (this statement)', amount: v.netProfit }, right: { label: 'Net profit (income statement)', amount: v.netProfit }, pass: true },
    { label: CHECK_LABELS.trialBalance, left: { label: 'Total debits', amount: v.debits }, right: { label: 'Total credits', amount: v.credits }, pass: true },
  ];
}

/* ---- 1 Jul to 31 Aug 2026, base set (design 4.4 to 4.10, 4.19) */

const BANK_PKR = 'Bank: PKR current account (development)';
const BANK_USD = 'Bank: USD account (development)';

export const GOLDEN_JUL_AUG: ExpectedSet = {
  balanceSheet: {
    assets: [
      [BANK_PKR, '1595000.00'],
      [BANK_USD, '281000.00'],
      ['Accounts receivable', '150000.00'],
      ['Computers and equipment', '450000.00'],
      ['Accumulated depreciation', '-7500.00'],
      ['Total assets', '2468500.00'],
    ],
    liabilities: [
      ['Income tax payable', '10000.00'],
      ['Loans', '500000.00'],
      ['Total liabilities', '510000.00'],
    ],
    equity: [
      ['Share capital', '1200000.00'],
      ['Retained earnings (incl. prior-year profit)', '400000.00'],
      ['Dividends', '-50000.00'],
      ['Profit for the current year', '408500.00'],
      ['Total equity', '1958500.00'],
      ['Total liabilities and equity', '2468500.00'],
    ],
    notes: { '1110': 'USD 1,000.00' },
    totals: { assets: '2468500.00', liabilities: '510000.00', equity: '1958500.00', liabilitiesAndEquity: '2468500.00', cash: '1876000.00', priorYearProfit: '100000.00', currentYearProfit: '408500.00' },
  },
  income: {
    revenue: [
      ['Service income', '678000.00'],
      ['Total revenue', '678000.00'],
    ],
    operatingExpenses: [
      ['Salary expense', '-200000.00'],
      ['Office expenses', '-60000.00'],
      ['Depreciation', '-7500.00'],
      ['Total operating expenses', '-267500.00'],
      ['Operating profit', '410500.00'],
    ],
    other: [
      ['Exchange gain or loss', '3000.00'],
      ['Finance costs (loan interest)', '-5000.00'],
      ['Net profit for the period', '408500.00'],
    ],
    totals: { revenue: '678000.00', operatingExpenses: '267500.00', operatingProfit: '410500.00', otherIncome: '3000.00', otherCosts: '5000.00', netProfit: '408500.00', expensesNetOfOtherIncome: '269500.00' },
  },
  comprehensive: {
    profitOrLoss: [
      ['Revenue', '678000.00'],
      ['Expenses net of other income', '-269500.00'],
      ['Net profit for the period', '408500.00'],
    ],
    oci: [
      ['Items that will not be reclassified to profit or loss', '0.00'],
      ['Total comprehensive income', '408500.00'],
    ],
    totals: { netProfit: '408500.00', oci: '0.00', totalComprehensiveIncome: '408500.00' },
  },
  trialBalance: {
    rows: [
      ['1100', '1595000.00', null],
      ['1110', '281000.00', null],
      ['1200', '150000.00', null],
      ['1500', '450000.00', null],
      ['1590', null, '7500.00'],
      ['2300', null, '10000.00'],
      ['2500', null, '500000.00'],
      ['3100', null, '1200000.00'],
      ['3300', null, '300000.00'],
      ['3400', '50000.00', null],
      ['4100', null, '778000.00'],
      ['4900', null, '3000.00'],
      ['5100', '200000.00', null],
      ['5200', '60000.00', null],
      ['5800', '7500.00', null],
      ['5860', '5000.00', null],
    ],
    totalDebit: '2798500.00',
    totalCredit: '2798500.00',
  },
  cashFlow: {
    operating: {
      profit: '408500.00',
      depreciation: '7500.00',
      fxAdjustment: '-3000.00',
      workingCapital: [
        ['1200', '-150000.00'],
        ['2300', '10000.00'],
      ],
      oci: '0.00',
      net: '273000.00',
    },
    investing: { lines: [['1500', '-150000.00']], net: '-150000.00' },
    financing: {
      lines: [
        ['2500', '500000.00'],
        ['3100', '200000.00'],
        ['3400', '-50000.00'],
      ],
      net: '650000.00',
    },
    fxEffect: '3000.00',
    netChange: '776000.00',
    start: '1100000.00',
    end: '1876000.00',
  },
  equity: { start: '1400000.00', profit: '408500.00', oci: '0.00', totalComprehensiveIncome: '408500.00', sharesIssued: '200000.00', dividends: '-50000.00', other: '0.00', end: '1958500.00' },
  checks: passingChecks({
    assets: '2468500.00',
    liabilitiesAndEquity: '2468500.00',
    profit: '408500.00',
    currentYearProfit: '408500.00',
    closingCash: '1876000.00',
    cashAndBank: '1876000.00',
    closingEquity: '1958500.00',
    totalEquity: '1958500.00',
    netProfit: '408500.00',
    debits: '2798500.00',
    credits: '2798500.00',
    fyLabel: '1 Jul 2026',
  }),
};

/* ---- July alone (the month snapshot) */

export const GOLDEN_JULY: ExpectedSet = {
  balanceSheet: {
    assets: [
      [BANK_PKR, '1510000.00'],
      [BANK_USD, '280500.00'],
      ['Accounts receivable', '150000.00'],
      ['Computers and equipment', '450000.00'],
      ['Accumulated depreciation', '-7500.00'],
      ['Total assets', '2383000.00'],
    ],
    liabilities: [
      ['Accounts payable', '60000.00'],
      ['Income tax payable', '10000.00'],
      ['Loans', '500000.00'],
      ['Total liabilities', '570000.00'],
    ],
    equity: [
      ['Share capital', '1000000.00'],
      ['Retained earnings (incl. prior-year profit)', '400000.00'],
      ['Profit for the current year', '413000.00'],
      ['Total equity', '1813000.00'],
      ['Total liabilities and equity', '2383000.00'],
    ],
    notes: { '1110': 'USD 1,000.00' },
    totals: { assets: '2383000.00', liabilities: '570000.00', equity: '1813000.00', liabilitiesAndEquity: '2383000.00', cash: '1790500.00', priorYearProfit: '100000.00', currentYearProfit: '413000.00' },
  },
  income: {
    revenue: [
      ['Service income', '678000.00'],
      ['Total revenue', '678000.00'],
    ],
    operatingExpenses: [
      ['Salary expense', '-200000.00'],
      ['Office expenses', '-60000.00'],
      ['Depreciation', '-7500.00'],
      ['Total operating expenses', '-267500.00'],
      ['Operating profit', '410500.00'],
    ],
    other: [
      ['Exchange gain or loss', '2500.00'],
      ['Net profit for the period', '413000.00'],
    ],
    totals: { revenue: '678000.00', operatingExpenses: '267500.00', operatingProfit: '410500.00', otherIncome: '2500.00', otherCosts: '0.00', netProfit: '413000.00', expensesNetOfOtherIncome: '265000.00' },
  },
  comprehensive: {
    profitOrLoss: [
      ['Revenue', '678000.00'],
      ['Expenses net of other income', '-265000.00'],
      ['Net profit for the period', '413000.00'],
    ],
    oci: [
      ['Items that will not be reclassified to profit or loss', '0.00'],
      ['Total comprehensive income', '413000.00'],
    ],
    totals: { netProfit: '413000.00', oci: '0.00', totalComprehensiveIncome: '413000.00' },
  },
  trialBalance: {
    rows: [
      ['1100', '1510000.00', null],
      ['1110', '280500.00', null],
      ['1200', '150000.00', null],
      ['1500', '450000.00', null],
      ['1590', null, '7500.00'],
      ['2100', null, '60000.00'],
      ['2300', null, '10000.00'],
      ['2500', null, '500000.00'],
      ['3100', null, '1000000.00'],
      ['3300', null, '300000.00'],
      ['4100', null, '778000.00'],
      ['4900', null, '2500.00'],
      ['5100', '200000.00', null],
      ['5200', '60000.00', null],
      ['5800', '7500.00', null],
    ],
    totalDebit: '2658000.00',
    totalCredit: '2658000.00',
  },
  cashFlow: {
    operating: {
      profit: '413000.00',
      depreciation: '7500.00',
      fxAdjustment: '-2500.00',
      workingCapital: [
        ['1200', '-150000.00'],
        ['2100', '60000.00'],
        ['2300', '10000.00'],
      ],
      oci: '0.00',
      net: '338000.00',
    },
    investing: { lines: [['1500', '-150000.00']], net: '-150000.00' },
    financing: { lines: [['2500', '500000.00']], net: '500000.00' },
    fxEffect: '2500.00',
    netChange: '690500.00',
    start: '1100000.00',
    end: '1790500.00',
  },
  equity: { start: '1400000.00', profit: '413000.00', oci: '0.00', totalComprehensiveIncome: '413000.00', sharesIssued: '0.00', dividends: '0.00', other: '0.00', end: '1813000.00' },
  checks: passingChecks({
    assets: '2383000.00',
    liabilitiesAndEquity: '2383000.00',
    profit: '413000.00',
    currentYearProfit: '413000.00',
    closingCash: '1790500.00',
    cashAndBank: '1790500.00',
    closingEquity: '1813000.00',
    totalEquity: '1813000.00',
    netProfit: '413000.00',
    debits: '2658000.00',
    credits: '2658000.00',
    fyLabel: '1 Jul 2026',
  }),
};

/* ---- August alone (only the figures the compare tests need) */

export const GOLDEN_AUGUST = { netProfit: '-4500.00' } as const;

/* ---- reversal of G6 (reversal dated 2026-07-16, window July) */

export const GOLDEN_REVERSAL_JULY = {
  netProfit: '473000.00',
  /** Accounts payable is zero at 31 Jul, so its line is left out. */
  payables: '0.00',
  assets: '2383000.00',
  liabilities: '510000.00',
  equity: '1873000.00',
} as const;

/* ---- OCI add-on (G17 added to the base set, window julAug, accounts GOLDEN_ACCOUNTS_WITH_OCI) */

export const GOLDEN_OCI_ADDON = {
  balanceSheet: { assets: '2488500.00', fixedAssets: '470000.00', equity: '1978500.00', ociLine: ['Other comprehensive income reserve', '20000.00'] as const, liabilitiesAndEquity: '2488500.00' },
  comprehensive: { netProfit: '408500.00', oci: '20000.00', totalComprehensiveIncome: '428500.00' },
  equity: { oci: '20000.00', end: '1978500.00' },
  cashFlow: { operating: '293000.00', oci: '20000.00', investing: '-170000.00', financing: '650000.00', netChange: '776000.00', end: '1876000.00' },
  allChecksPass: true,
} as const;

/* ---- a bad chart: the role of 2500 set to null (window julAug) */

export const GOLDEN_BAD_CHART = {
  /** The role removed from this account. */
  code: '2500',
  cashFlow: { financing: '150000.00', netChange: '276000.00', end: '1376000.00' },
  check3: { left: '1376000.00', right: '1876000.00', pass: false },
  warningMessage: '2500 Loans has movements but no statement role',
} as const;

/* ---- the mark-final dataset (window septOct, accounts: development chart) */

export const GOLDEN_MARK_FINAL: ExpectedSet = {
  balanceSheet: {
    assets: [
      [BANK_PKR, '600000.00'],
      ['Total assets', '600000.00'],
    ],
    liabilities: [
      ['Salary payable', '60000.00'],
      ['Total liabilities', '60000.00'],
    ],
    equity: [
      ['Share capital', '500000.00'],
      ['Profit for the current year', '40000.00'],
      ['Total equity', '540000.00'],
      ['Total liabilities and equity', '600000.00'],
    ],
    notes: {},
    totals: { assets: '600000.00', liabilities: '60000.00', equity: '540000.00', liabilitiesAndEquity: '600000.00', cash: '600000.00', priorYearProfit: '0.00', currentYearProfit: '40000.00' },
  },
  income: {
    revenue: [
      ['Service income', '100000.00'],
      ['Total revenue', '100000.00'],
    ],
    operatingExpenses: [
      ['Salary expense', '-60000.00'],
      ['Total operating expenses', '-60000.00'],
      ['Operating profit', '40000.00'],
    ],
    other: [['Net profit for the period', '40000.00']],
    totals: { revenue: '100000.00', operatingExpenses: '60000.00', operatingProfit: '40000.00', otherIncome: '0.00', otherCosts: '0.00', netProfit: '40000.00', expensesNetOfOtherIncome: '60000.00' },
  },
  comprehensive: {
    profitOrLoss: [
      ['Revenue', '100000.00'],
      ['Expenses net of other income', '-60000.00'],
      ['Net profit for the period', '40000.00'],
    ],
    oci: [
      ['Items that will not be reclassified to profit or loss', '0.00'],
      ['Total comprehensive income', '40000.00'],
    ],
    totals: { netProfit: '40000.00', oci: '0.00', totalComprehensiveIncome: '40000.00' },
  },
  trialBalance: {
    rows: [
      ['1100', '600000.00', null],
      ['2200', null, '60000.00'],
      ['3100', null, '500000.00'],
      ['4100', null, '100000.00'],
      ['5100', '60000.00', null],
    ],
    totalDebit: '660000.00',
    totalCredit: '660000.00',
  },
  cashFlow: {
    operating: { profit: '40000.00', depreciation: '0.00', fxAdjustment: '0.00', workingCapital: [['2200', '60000.00']], oci: '0.00', net: '100000.00' },
    investing: { lines: [], net: '0.00' },
    financing: { lines: [['3100', '500000.00']], net: '500000.00' },
    fxEffect: '0.00',
    netChange: '600000.00',
    start: '0.00',
    end: '600000.00',
  },
  equity: { start: '0.00', profit: '40000.00', oci: '0.00', totalComprehensiveIncome: '40000.00', sharesIssued: '500000.00', dividends: '0.00', other: '0.00', end: '540000.00' },
  checks: passingChecks({
    assets: '600000.00',
    liabilitiesAndEquity: '600000.00',
    profit: '40000.00',
    currentYearProfit: '40000.00',
    closingCash: '600000.00',
    cashAndBank: '600000.00',
    closingEquity: '540000.00',
    totalEquity: '540000.00',
    netProfit: '40000.00',
    debits: '660000.00',
    credits: '660000.00',
    fyLabel: '1 Jul 2026',
  }),
};

/* ---- the balance sheet at 30 Jun 2026 (the compare column of the balance sheet for 1 Jul to 31 Aug) */

export const GOLDEN_COMPARE_BALANCE_SHEET_AT_30_JUN = {
  assets: [
    [BANK_PKR, '1100000.00'],
    ['Computers and equipment', '300000.00'],
    ['Total assets', '1400000.00'],
  ],
  liabilities: [['Total liabilities', '0.00']],
  equity: [
    ['Share capital', '1000000.00'],
    ['Retained earnings (incl. prior-year profit)', '300000.00'],
    ['Profit for the current year', '100000.00'],
    ['Total equity', '1400000.00'],
    ['Total liabilities and equity', '1400000.00'],
  ],
  totals: { assets: '1400000.00', liabilities: '0.00', equity: '1400000.00', priorYearProfit: '0.00', currentYearProfit: '100000.00' },
} as const;

/* ---- compare and change percent (design 4.11; A2c) */

export const GOLDEN_COMPARE = {
  /** `previousPeriod(from, to)`: whole months compare with the same number of whole months, otherwise the same number of days. */
  previousPeriods: [
    { from: '2026-11-01', to: '2026-11-30', previous: { from: '2026-10-01', to: '2026-10-31' } },
    { from: '2026-07-01', to: '2026-08-31', previous: { from: '2026-05-01', to: '2026-06-30' } },
    { from: '2026-07-01', to: '2027-06-30', previous: { from: '2025-07-01', to: '2026-06-30' } },
    { from: '2026-11-01', to: '2026-11-19', previous: { from: '2026-10-13', to: '2026-10-31' } },
  ],
  /** `changePercent(current, previous)`: digits of the design's examples (see the header note on the minus sign). */
  changePercent: [
    { what: 'total assets, 31 Aug against 30 Jun', current: '2468500.00', previous: '1400000.00', percent: '+76.3%' },
    { what: 'net profit, August against July', current: '-4500.00', previous: '413000.00', percent: '-101.1%' },
    { what: 'loans against nothing', current: '500000.00', previous: '0.00', percent: null },
    { what: 'a positive against a negative base', current: '100.00', previous: '-50.00', percent: '+300.0%' },
  ],
} as const;

/* ---- USD display at 281.00 (design 4.12; A2c) */

export const GOLDEN_USD = {
  rate: '281.000000',
  rateDate: '2026-08-31',
  /** Balance sheet at 31 Aug 2026: each total is round2(PKR total / rate), never a sum of rounded lines. */
  balanceSheet: { assets: '8784.70', liabilities: '1814.95', equity: '6969.75' },
} as const;

/* ---- the other reports (design 4.16; A2c) */

export const GOLDEN_REPORTS = {
  /** Tax payable, 1 Jul to 31 Aug: account 2300 (role tax_payable). */
  taxPayable: { code: '2300', opening: '0.00', added: '10000.00', paid: '0.00', closing: '10000.00' },
  /** Profit by project, 1 Jul to 31 Aug; the profits add up to the net profit of 408,500.00. */
  profitByProject: [
    { project: 'P1', revenue: '400000.00', costs: '60000.00', profit: '340000.00' },
    { project: 'P2', revenue: '278000.00', costs: '0.00', profit: '278000.00' },
    { project: 'No project', revenue: '3000.00', costs: '212500.00', profit: '-209500.00' },
  ],
  profitByProjectTotal: '408500.00',
  /** Unpaid invoices by age: client A with two open invoices, report date 2026-08-31 (ages 11 and 52 days). */
  agingExample: {
    reportDate: '2026-08-31',
    invoices: [
      { issued: '2026-08-20', amount: '100000.00', ageDays: 11 },
      { issued: '2026-07-10', amount: '50000.00', ageDays: 52 },
    ],
    row: { invoices: 2, bucket0to30: '100000.00', bucket31to60: '50000.00', bucket61to90: '0.00', bucket90plus: '0.00', total: '150000.00' },
  },
} as const;
