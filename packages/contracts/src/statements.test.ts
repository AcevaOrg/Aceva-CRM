import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as everything from './index';
import * as statements from './statements';
import {
  CHANGE_PERCENT_KPI_MIN_BASE,
  FINANCIAL_REPORT_TYPES,
  FINANCIAL_STATEMENT_CHECK_LABELS,
  FINANCIAL_STATEMENT_MAX_RANGE_DAYS,
  FINANCIAL_STATEMENT_STATUSES,
  FINANCIAL_STATEMENT_TYPES,
  FINANCIAL_STATEMENT_VIEW_TYPES,
  FINANCIAL_STATEMENT_WARNING_CODES,
  changePercent,
  financialReportExportQuerySchema,
  financialReportParamsSchema,
  financialReportQuerySchema,
  financialStatementExportAuditDetailsSchema,
  financialStatementExportQuerySchema,
  financialStatementFinalAuditDetailsSchema,
  financialStatementMarkFinalSchema,
  financialStatementParamsSchema,
  financialStatementQuerySchema,
  financialStatementSnapshotAuditDetailsSchema,
  financialStatementSnapshotListViewSchema,
  financialStatementSnapshotParamsSchema,
  financialStatementViewSchema,
  type FinancialStatementViewType,
} from './index';
import { FINANCIAL_STATEMENT_ROLES, createAccountSchema, financialStatementRoleSchema, updateAccountSchema } from './index';

const ACCOUNT_ID = '3f2b8c1e-5a4d-4e6b-9c7a-1d2e3f4a5b6c';
const ENTRY_ID = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SHA = 'a'.repeat(64);
const AT = '2026-09-01T07:30:00.000Z';

const addDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

// ----------------------------------------------------------------------------------------------------------------- constants

describe('statement and report constants', () => {
  it('has five statements, six reports and eleven view types, all different', () => {
    expect([...FINANCIAL_STATEMENT_TYPES]).toEqual(['balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive']);
    expect([...FINANCIAL_REPORT_TYPES]).toEqual(['trial-balance', 'general-ledger', 'ar-aging', 'ap-due', 'profit-by-project', 'tax-payable']);
    expect(FINANCIAL_STATEMENT_VIEW_TYPES).toHaveLength(11);
    expect(new Set(FINANCIAL_STATEMENT_VIEW_TYPES).size).toBe(11);
  });

  it('pins the exact check labels the screen shows (design 4.10)', () => {
    expect(FINANCIAL_STATEMENT_CHECK_LABELS).toEqual({
      'balance-sheet': 'Assets must equal liabilities plus equity',
      income: 'Profit must equal the current-year profit in equity',
      'cash-flow': 'Closing cash must equal cash and bank on the balance sheet',
      equity: 'Closing equity must equal equity on the balance sheet',
      comprehensive: 'Net profit must match the income statement',
      'trial-balance': 'Total debits must equal total credits',
    });
    expect(new Set(Object.values(FINANCIAL_STATEMENT_CHECK_LABELS)).size).toBe(6);
  });

  it('pins the warning codes, the statuses and the range limit', () => {
    expect([...FINANCIAL_STATEMENT_WARNING_CODES]).toEqual(['unmapped_account', 'usd_not_revalued']);
    expect([...FINANCIAL_STATEMENT_STATUSES]).toEqual(['draft', 'final', 'snapshot']);
    expect(FINANCIAL_STATEMENT_MAX_RANGE_DAYS).toBe(3660);
    expect(CHANGE_PERCENT_KPI_MIN_BASE).toBe('0.50');
  });
});

// ------------------------------------------------------------------------------------------------------------------ requests

describe('path parameters', () => {
  it('accepts the five statements and refuses everything else on /statements/:type', () => {
    for (const type of FINANCIAL_STATEMENT_TYPES) expect(financialStatementParamsSchema.safeParse({ type }).success).toBe(true);
    for (const type of ['trial-balance', 'general-ledger', 'Balance-Sheet', 'balance_sheet', 'income-statement', '', 'cash flow']) {
      expect(financialStatementParamsSchema.safeParse({ type }).success).toBe(false);
    }
    expect(financialStatementParamsSchema.safeParse({}).success).toBe(false);
  });

  it('accepts the six reports and refuses everything else on /reports/:type', () => {
    for (const type of FINANCIAL_REPORT_TYPES) expect(financialReportParamsSchema.safeParse({ type }).success).toBe(true);
    for (const type of ['income', 'balance-sheet', 'aging', 'profit', 'tax', '']) expect(financialReportParamsSchema.safeParse({ type }).success).toBe(false);
  });

  it('accepts a month for /statements/snapshots/:month and refuses a day or a bad month', () => {
    expect(financialStatementSnapshotParamsSchema.safeParse({ month: '2026-11' }).success).toBe(true);
    for (const month of ['2026-13', '2026-00', '2026-1', '2026-11-01', '26-11', '', 'Nov 2026']) expect(financialStatementSnapshotParamsSchema.safeParse({ month }).success).toBe(false);
  });
});

describe('statement query (GET /statements/:type)', () => {
  const ok = { from: '2026-07-01', to: '2026-08-31' };

  it('accepts a range alone and fills the defaults: PKR, no compare, no version', () => {
    const r = financialStatementQuerySchema.parse(ok);
    expect(r).toEqual({ from: '2026-07-01', to: '2026-08-31', currency: 'PKR', compare: false, version: undefined });
  });

  it('accepts every field as the query string sends it (text) and turns compare and version into a boolean and a number', () => {
    const r = financialStatementQuerySchema.parse({ ...ok, currency: 'USD', compare: 'true', version: '2' });
    expect(r).toMatchObject({ currency: 'USD', compare: true, version: 2 });
    expect(financialStatementQuerySchema.parse({ ...ok, compare: 'false' }).compare).toBe(false);
  });

  it('treats an empty query value as not given', () => {
    const r = financialStatementQuerySchema.parse({ ...ok, currency: '', compare: '', version: '' });
    expect(r).toMatchObject({ currency: 'PKR', compare: false, version: undefined });
  });

  it('accepts a one-day range, a leap day and a range of exactly 3,660 days', () => {
    expect(financialStatementQuerySchema.safeParse({ from: '2026-11-19', to: '2026-11-19' }).success).toBe(true);
    expect(financialStatementQuerySchema.safeParse({ from: '2028-02-29', to: '2028-02-29' }).success).toBe(true);
    expect(financialStatementQuerySchema.safeParse({ from: '2016-01-01', to: addDays('2016-01-01', 3660) }).success).toBe(true);
  });

  it('refuses a range longer than 3,660 days', () => {
    const r = financialStatementQuerySchema.safeParse({ from: '2016-01-01', to: addDays('2016-01-01', 3661) });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]?.path).toEqual(['to']);
  });

  it('refuses a range that ends before it starts, and says where', () => {
    const r = financialStatementQuerySchema.safeParse({ from: '2026-08-31', to: '2026-07-01' });
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.issues).toHaveLength(1);
      expect(r.error.issues[0]).toMatchObject({ path: ['to'], message: 'The range ends before it starts' });
    }
  });

  it('refuses bad or missing dates', () => {
    for (const bad of ['2026-13-01', '2026-02-30', '2027-02-29', '2026-00-10', '26-01-01', '2026-1-1', '2026/07/01', '01-07-2026', '2026-07-01T00:00:00Z', 'yesterday', '']) {
      expect(financialStatementQuerySchema.safeParse({ from: bad, to: '2026-08-31' }).success).toBe(false);
      expect(financialStatementQuerySchema.safeParse({ from: '2026-07-01', to: bad }).success).toBe(false);
    }
    expect(financialStatementQuerySchema.safeParse({ to: '2026-08-31' }).success).toBe(false);
    expect(financialStatementQuerySchema.safeParse({ from: '2026-07-01' }).success).toBe(false);
    expect(financialStatementQuerySchema.safeParse({}).success).toBe(false);
  });

  it('refuses an unknown or badly written currency', () => {
    for (const currency of ['EUR', 'usd', 'Usd', 'PKRS', 'GBP', ' USD']) expect(financialStatementQuerySchema.safeParse({ ...ok, currency }).success).toBe(false);
  });

  it('refuses a compare flag that is not true or false', () => {
    for (const compare of ['yes', '1', '0', 'TRUE', 'True', 'on']) expect(financialStatementQuerySchema.safeParse({ ...ok, compare }).success).toBe(false);
  });

  it('refuses a version that is not a whole number from 1', () => {
    for (const version of ['0', '-1', '1.5', 'abc', '1e2', ' 2', '2 ', '00', '10000']) expect(financialStatementQuerySchema.safeParse({ ...ok, version }).success).toBe(false);
    expect(financialStatementQuerySchema.parse({ ...ok, version: '9999' }).version).toBe(9999);
  });

  it('drops a field that is not part of the request (no amounts can sneak in)', () => {
    const r = financialStatementQuerySchema.parse({ ...ok, amount: '5.00', accountId: ACCOUNT_ID });
    expect(r).not.toHaveProperty('amount');
    expect(r).not.toHaveProperty('accountId');
  });
});

describe('report query (GET /reports/:type)', () => {
  const ok = { from: '2026-07-01', to: '2026-08-31' };

  it('accepts the common query and defaults `by` to project', () => {
    expect(financialReportQuerySchema.parse(ok)).toEqual({ ...ok, currency: 'PKR', compare: false, version: undefined, accountId: undefined, by: 'project' });
  });

  it('accepts an account (general ledger) and `by=client` (profit report)', () => {
    const r = financialReportQuerySchema.parse({ ...ok, accountId: ACCOUNT_ID, by: 'client', currency: 'USD' });
    expect(r).toMatchObject({ accountId: ACCOUNT_ID, by: 'client', currency: 'USD' });
  });

  it('treats an empty account or empty `by` as not given', () => {
    expect(financialReportQuerySchema.parse({ ...ok, accountId: '', by: '' })).toMatchObject({ accountId: undefined, by: 'project' });
  });

  it('refuses an account that is not a UUID and a `by` that is neither project nor client', () => {
    for (const accountId of ['acc-1110', '1110', 'not-a-uuid', '3f2b8c1e-5a4d-4e6b-9c7a']) expect(financialReportQuerySchema.safeParse({ ...ok, accountId }).success).toBe(false);
    for (const by of ['vendor', 'Project', 'projects', 'all']) expect(financialReportQuerySchema.safeParse({ ...ok, by }).success).toBe(false);
  });

  it('applies the same range rules', () => {
    expect(financialReportQuerySchema.safeParse({ from: '2026-08-31', to: '2026-07-01' }).success).toBe(false);
    expect(financialReportQuerySchema.safeParse({ from: '2026-02-30', to: '2026-08-31' }).success).toBe(false);
    expect(financialReportQuerySchema.safeParse({ ...ok, currency: 'EUR' }).success).toBe(false);
  });
});

describe('export queries (GET .../export)', () => {
  const ok = { from: '2026-07-01', to: '2026-08-31' };

  it('defaults to CSV and accepts the printable page', () => {
    expect(financialStatementExportQuerySchema.parse(ok).format).toBe('csv');
    expect(financialStatementExportQuerySchema.parse({ ...ok, format: 'html' }).format).toBe('html');
    expect(financialStatementExportQuerySchema.parse({ ...ok, format: 'csv', currency: 'USD', compare: 'true' })).toMatchObject({ format: 'csv', currency: 'USD', compare: true });
    expect(financialStatementExportQuerySchema.parse({ ...ok, format: '' }).format).toBe('csv');
  });

  it('refuses a format that is not csv or html (no pdf or xlsx files are built)', () => {
    for (const format of ['pdf', 'xlsx', 'CSV', 'HTML', 'json', 'txt']) {
      expect(financialStatementExportQuerySchema.safeParse({ ...ok, format }).success).toBe(false);
      expect(financialReportExportQuerySchema.safeParse({ ...ok, format }).success).toBe(false);
    }
  });

  it('refuses the same bad ranges and currencies as the read', () => {
    expect(financialStatementExportQuerySchema.safeParse({ from: '2026-08-31', to: '2026-07-01' }).success).toBe(false);
    expect(financialStatementExportQuerySchema.safeParse({ ...ok, currency: 'EUR' }).success).toBe(false);
    expect(financialStatementExportQuerySchema.safeParse({ from: '2026-13-01', to: '2026-08-31' }).success).toBe(false);
    expect(financialReportExportQuerySchema.safeParse({ from: '2016-01-01', to: addDays('2016-01-01', 3661) }).success).toBe(false);
  });

  it('the report export also takes the account and `by`', () => {
    const r = financialReportExportQuerySchema.parse({ ...ok, accountId: ACCOUNT_ID, by: 'client', format: 'html' });
    expect(r).toMatchObject({ accountId: ACCOUNT_ID, by: 'client', format: 'html' });
    expect(financialReportExportQuerySchema.safeParse({ ...ok, accountId: 'x' }).success).toBe(false);
    expect(financialStatementExportQuerySchema.parse({ ...ok, accountId: ACCOUNT_ID })).not.toHaveProperty('accountId');
  });
});

describe('mark-final body (POST /statements/:type/mark-final)', () => {
  it('accepts a range', () => {
    expect(financialStatementMarkFinalSchema.parse({ from: '2026-09-01', to: '2026-10-31' })).toEqual({ from: '2026-09-01', to: '2026-10-31' });
  });

  it('refuses a missing field, a bad day, a backwards range and a range that is too long', () => {
    expect(financialStatementMarkFinalSchema.safeParse({ from: '2026-09-01' }).success).toBe(false);
    expect(financialStatementMarkFinalSchema.safeParse({ to: '2026-10-31' }).success).toBe(false);
    expect(financialStatementMarkFinalSchema.safeParse({}).success).toBe(false);
    expect(financialStatementMarkFinalSchema.safeParse({ from: '2026-09-31', to: '2026-10-31' }).success).toBe(false);
    expect(financialStatementMarkFinalSchema.safeParse({ from: '2026-10-31', to: '2026-09-01' }).success).toBe(false);
    expect(financialStatementMarkFinalSchema.safeParse({ from: '2016-01-01', to: addDays('2016-01-01', 3661) }).success).toBe(false);
  });

  it('keeps only from and to (a client cannot send figures to be "made final")', () => {
    const r = financialStatementMarkFinalSchema.parse({ from: '2026-09-01', to: '2026-10-31', amount: '1.00', content: {}, sha256: SHA });
    expect(Object.keys(r).sort()).toEqual(['from', 'to']);
  });
});

// -------------------------------------------------------------------------------------------------------------------- views

type Cells = Record<string, string | number | null>;

const heading = (key: string, label: string) => ({ key, label, depth: 0, amount: '' });
const money = (key: string, label: string, amount: string, extra: Record<string, unknown> = {}) => ({ key, label, depth: 1, amount, ...extra });
const total = (key: string, label: string, amount: string, extra: Record<string, unknown> = {}) => ({ key, label, depth: 0, amount, isTotal: true, ...extra });
const check = (label: string, left: [string, string], right: [string, string], pass = true) => ({
  label,
  left: { label: left[0], amount: left[1] },
  right: { label: right[0], amount: right[1] },
  pass,
});
const col = (key: string, label: string, kind: 'money' | 'text' | 'date' | 'mono' | 'number' | 'percent', align?: 'left' | 'right') => ({ key, label, kind, ...(align ? { align } : {}) });
const row = (id: string, cells: Cells, extra: Record<string, unknown> = {}) => ({ id, cells, ...extra });

const base = {
  from: '2026-07-01',
  to: '2026-08-31',
  currency: 'PKR',
  rate: '1.000000',
  rateDate: null,
  sections: [] as unknown[],
  checks: [] as unknown[],
  warnings: [] as unknown[],
  status: 'draft',
  generatedAt: AT,
};

/** One full, realistic sample for each of the eleven types (the golden figures of design 4.4 to 4.16). */
const SAMPLES: Record<FinancialStatementViewType, () => Record<string, unknown>> = {
  'balance-sheet': () => ({
    ...base,
    type: 'balance-sheet',
    compare: { from: '2026-05-01', to: '2026-06-30' },
    sections: [
      {
        title: 'Assets',
        lines: [
          heading('hdr:assets', 'Assets'),
          money('acc:1100', 'Bank: PKR current account (development)', '1595000.00', { accountId: ACCOUNT_ID, code: '1100', compareAmount: '1100000.00' }),
          money('acc:1110', 'Bank: USD account (development)', '281000.00', { accountId: ENTRY_ID, code: '1110', note: 'USD 1,000.00', compareAmount: '0.00' }),
          money('acc:1590', 'Accumulated depreciation', '-7500.00', { code: '1590', compareAmount: '0.00' }),
          total('tot:assets', 'Total assets', '2468500.00', { compareAmount: '1400000.00' }),
        ],
      },
      {
        title: 'Equity',
        lines: [
          money('eq:current-profit', 'Profit for the current year', '408500.00', { note: 'From 1 Jul 2026', compareAmount: '100000.00' }),
          { key: 'tot:equity', label: 'Total equity', depth: 0, amount: '1958500.00', isSubtotal: true },
        ],
      },
    ],
    checks: [check(FINANCIAL_STATEMENT_CHECK_LABELS['balance-sheet'], ['Total assets', '2468500.00'], ['Liabilities + equity', '2468500.00'])],
    warnings: [{ code: 'usd_not_revalued', message: 'USD balances were not revalued in August 2026' }],
  }),
  income: () => ({
    ...base,
    type: 'income',
    sections: [
      { title: 'Revenue', lines: [money('acc:4100', 'Service income', '678000.00', { code: '4100' }), total('tot:revenue', 'Total revenue', '678000.00')] },
      { title: 'Operating expenses', lines: [money('acc:5100', 'Salary expense', '-200000.00', { code: '5100' }), total('tot:opex', 'Total operating expenses', '-267500.00')] },
      { title: 'Result', lines: [{ key: 'sub:operating', label: 'Operating profit', depth: 0, amount: '410500.00', isSubtotal: true }, total('tot:net', 'Net profit for the period', '408500.00')] },
    ],
    checks: [check(FINANCIAL_STATEMENT_CHECK_LABELS.income, ['Profit from 1 Jul 2026 (income statement)', '408500.00'], ['Current-year profit (balance sheet)', '408500.00'])],
    warnings: [{ code: 'unmapped_account', message: '2500 Loans has movements but no statement role', accountId: ACCOUNT_ID }],
  }),
  'cash-flow': () => ({
    ...base,
    type: 'cash-flow',
    sections: [
      { title: 'Operating activities', lines: [money('cf:profit', 'Net profit for the period', '408500.00'), money('cf:addback', 'Add back: depreciation', '7500.00'), total('cf:operating', 'Net cash from operating activities', '273000.00')] },
      { title: 'Investing activities', lines: [money('acc:1500', 'Purchase of Computers and equipment', '-150000.00', { accountId: ACCOUNT_ID, code: '1500' })] },
      { title: 'Cash position', lines: [money('cf:start', 'Cash and bank at the start of the period', '1100000.00'), total('cf:end', 'Cash and bank at the end of the period', '1876000.00')] },
    ],
    checks: [check(FINANCIAL_STATEMENT_CHECK_LABELS['cash-flow'], ['Closing cash (cash flow)', '1876000.00'], ['Cash and bank (balance sheet)', '1876000.00'])],
  }),
  equity: () => ({
    ...base,
    type: 'equity',
    status: 'final',
    finalBy: 'ACV-0003',
    finalAt: AT,
    sections: [
      {
        title: 'Changes in equity',
        lines: [money('eq:start', 'Equity at the start of the period', '1400000.00'), money('eq:profit', 'Profit for the period', '408500.00'), money('eq:div', 'Dividends', '-50000.00'), total('eq:end', 'Equity at the end of the period', '1958500.00')],
      },
    ],
    checks: [check(FINANCIAL_STATEMENT_CHECK_LABELS.equity, ['Closing equity (this statement)', '1958500.00'], ['Total equity (balance sheet)', '1958500.00'])],
  }),
  comprehensive: () => ({
    ...base,
    type: 'comprehensive',
    from: '2026-07-01',
    to: '2026-07-31',
    status: 'snapshot',
    snapshotAt: AT,
    snapshotVersion: 1,
    integrity: { sha256: SHA, verified: true, liveMatches: true },
    notice: 'The closed-month snapshot is still being prepared',
    sections: [
      { title: 'Profit or loss', lines: [money('ci:revenue', 'Revenue', '678000.00'), total('ci:net', 'Net profit for the period', '413000.00')] },
      { title: 'Other comprehensive income', lines: [money('ci:oci', 'Items that will not be reclassified to profit or loss', '0.00', { note: 'None this period: exchange differences go to profit or loss' }), total('ci:total', 'Total comprehensive income', '413000.00')] },
    ],
    checks: [check(FINANCIAL_STATEMENT_CHECK_LABELS.comprehensive, ['Net profit (this statement)', '413000.00'], ['Net profit (income statement)', '413000.00'])],
  }),
  'trial-balance': () => ({
    ...base,
    type: 'trial-balance',
    table: {
      columns: [col('code', 'Code', 'mono'), col('account', 'Account', 'text'), col('debit', 'Debit', 'money', 'right'), col('credit', 'Credit', 'money', 'right')],
      rows: [
        row('acc:1100', { code: '1100', account: 'Bank: PKR current account (development)', debit: '1595000.00', credit: '' }, { accountId: ACCOUNT_ID }),
        row('acc:2500', { code: '2500', account: 'Loans', debit: '', credit: '500000.00' }),
        row('total', { code: '', account: 'Total', debit: '2798500.00', credit: '2798500.00' }, { isTotal: true }),
      ],
    },
    checks: [check(FINANCIAL_STATEMENT_CHECK_LABELS['trial-balance'], ['Total debits', '2798500.00'], ['Total credits', '2798500.00'])],
  }),
  'general-ledger': () => ({
    ...base,
    type: 'general-ledger',
    accountId: ACCOUNT_ID,
    table: {
      columns: [col('date', 'Date', 'date'), col('number', 'Number', 'mono'), col('description', 'Description', 'text'), col('debit', 'Debit', 'money', 'right'), col('credit', 'Credit', 'money', 'right'), col('balance', 'Balance', 'money', 'right')],
      rows: [
        row('open', { date: '2026-07-01', number: '', description: 'Opening balance', debit: null, credit: null, balance: '1100000.00' }, { tone: 'muted' }),
        row('line:1', { date: '2026-07-12', number: 'JE-2026-0007', description: 'Payment received', debit: '250000.00', credit: '', balance: '1350000.00' }, { entryId: ENTRY_ID }),
        row('close', { date: '2026-08-31', number: '', description: 'Closing balance', debit: null, credit: null, balance: '1595000.00' }, { isTotal: true }),
      ],
    },
  }),
  'ar-aging': () => ({
    ...base,
    type: 'ar-aging',
    table: {
      columns: [col('client', 'Client', 'text'), col('invoices', 'Invoices', 'number', 'right'), col('d30', '0-30', 'money', 'right'), col('d60', '31-60', 'money', 'right'), col('d90', '61-90', 'money', 'right'), col('d90p', '90+', 'money', 'right'), col('total', 'Total', 'money', 'right')],
      rows: [
        row('party:a', { client: 'Client A', invoices: 2, d30: '100000.00', d60: '50000.00', d90: '0.00', d90p: '0.00', total: '150000.00' }, { tone: 'warning' }),
        row('total', { client: 'Total', invoices: 2, d30: '100000.00', d60: '50000.00', d90: '0.00', d90p: '0.00', total: '150000.00' }, { isTotal: true }),
      ],
    },
  }),
  'ap-due': () => ({
    ...base,
    type: 'ap-due',
    table: {
      columns: [col('number', 'Bill', 'mono'), col('vendor', 'Vendor', 'text'), col('due', 'Due', 'date'), col('when', 'When', 'text'), col('outstanding', 'Outstanding', 'money', 'right')],
      rows: [row('bill:1', { number: 'BILL-0001', vendor: 'Office landlord', due: '2026-08-25', when: '6 days overdue', outstanding: '60000.00' }, { tone: 'danger' })],
    },
  }),
  'profit-by-project': () => ({
    ...base,
    type: 'profit-by-project',
    table: {
      columns: [col('project', 'Project', 'text'), col('revenue', 'Revenue', 'money', 'right'), col('costs', 'Costs', 'money', 'right'), col('profit', 'Profit', 'money', 'right'), col('margin', 'Margin', 'percent', 'right')],
      rows: [
        row('p1', { project: 'P1', revenue: '400000.00', costs: '60000.00', profit: '340000.00', margin: '85.0' }),
        row('none', { project: 'No project', revenue: '3000.00', costs: '212500.00', profit: '-209500.00', margin: null }, { tone: 'muted' }),
      ],
    },
  }),
  'tax-payable': () => ({
    ...base,
    type: 'tax-payable',
    table: {
      columns: [col('account', 'Account', 'text'), col('code', 'Code', 'mono'), col('opening', 'Opening', 'money', 'right'), col('added', 'Added', 'money', 'right'), col('paid', 'Paid or adjusted', 'money', 'right'), col('closing', 'Closing', 'money', 'right')],
      rows: [row('acc:2300', { account: 'Income tax payable', code: '2300', opening: '0.00', added: '10000.00', paid: '0.00', closing: '10000.00' }, { accountId: ACCOUNT_ID })],
    },
  }),
};

describe('FinancialStatementView', () => {
  it.each(FINANCIAL_STATEMENT_VIEW_TYPES)('accepts a full sample of the type %s', (type) => {
    const sample = SAMPLES[type]();
    expect(sample.type).toBe(type);
    const r = financialStatementViewSchema.safeParse(sample);
    expect(r.error?.issues).toBeUndefined();
    expect(r.success).toBe(true);
  });

  it('has a sample for exactly the eleven types', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...FINANCIAL_STATEMENT_VIEW_TYPES].sort());
  });

  it('accepts a USD view with the rate and its date, and a view with the smallest possible content', () => {
    const usd = { ...SAMPLES['balance-sheet'](), currency: 'USD', rate: '281.000000', rateDate: '2026-08-31' };
    expect(financialStatementViewSchema.safeParse(usd).success).toBe(true);
    expect(financialStatementViewSchema.safeParse({ ...base, type: 'income' }).success).toBe(true);
  });

  it('keeps the heading line (empty amount) and the compare amount as sent', () => {
    const view = financialStatementViewSchema.parse(SAMPLES['balance-sheet']());
    const assets = view.sections[0]!.lines;
    expect(assets[0]).toMatchObject({ key: 'hdr:assets', amount: '' });
    expect(assets[1]).toMatchObject({ amount: '1595000.00', compareAmount: '1100000.00' });
    expect(assets[3]).toMatchObject({ amount: '-7500.00' });
  });

  const refused = (change: (v: Record<string, unknown>) => void) => {
    const v = SAMPLES['balance-sheet']();
    change(v);
    return financialStatementViewSchema.safeParse(v).success;
  };
  const withLine = (patch: Record<string, unknown>) => (v: Record<string, unknown>) => {
    const sections = v.sections as { lines: Record<string, unknown>[] }[];
    Object.assign(sections[0]!.lines[1]!, patch);
  };

  it('refuses an unknown type, status, currency or warning code', () => {
    expect(refused((v) => (v.type = 'profit-and-loss'))).toBe(false);
    expect(refused((v) => (v.status = 'frozen'))).toBe(false);
    expect(refused((v) => (v.currency = 'EUR'))).toBe(false);
    expect(refused((v) => (v.warnings = [{ code: 'something_else', message: 'x' }]))).toBe(false);
  });

  it('refuses an amount that is not a signed decimal with two decimals', () => {
    for (const amount of ['1,595,000.00', '1595000', '1595000.0', '1595000.000', '(7500.00)', '−7500.00', '+7500.00', 'abc', '1e5', ' 5.00', 1595000]) {
      expect(refused(withLine({ amount }))).toBe(false);
    }
    expect(refused(withLine({ compareAmount: '12.5' }))).toBe(false);
  });

  it('refuses a rate, a day, a time, an Emp-ID, a hash and an account id that are written wrongly', () => {
    expect(refused((v) => (v.rate = '281'))).toBe(false);
    expect(refused((v) => (v.rate = '281.00'))).toBe(false);
    expect(refused((v) => (v.from = '2026-7-1'))).toBe(false);
    expect(refused((v) => (v.generatedAt = '2026-09-01 07:30'))).toBe(false);
    expect(refused((v) => (v.finalBy = 'ACV-3'))).toBe(false);
    expect(refused((v) => (v.finalBy = ACCOUNT_ID))).toBe(false);
    expect(refused((v) => (v.integrity = { sha256: 'xyz', verified: true, liveMatches: null }))).toBe(false);
    expect(refused((v) => (v.integrity = { sha256: SHA.toUpperCase(), verified: true, liveMatches: null }))).toBe(false);
    expect(refused(withLine({ accountId: 'acc-1110' }))).toBe(false);
    expect(refused((v) => (v.snapshotVersion = 0))).toBe(false);
  });

  it('refuses a view with a missing part: checks, warnings, sections or the day range', () => {
    for (const key of ['checks', 'warnings', 'sections', 'from', 'to', 'currency', 'rate', 'status', 'generatedAt', 'type']) {
      expect(refused((v) => delete v[key])).toBe(false);
    }
  });

  it('refuses a table with a bad column kind or a cell that is neither text, number nor empty', () => {
    const bad = SAMPLES['trial-balance']() as { table: { columns: Record<string, unknown>[]; rows: { cells: Record<string, unknown> }[] } };
    bad.table.columns[0]!.kind = 'currency';
    expect(financialStatementViewSchema.safeParse(bad).success).toBe(false);
    const badCell = SAMPLES['trial-balance']() as { table: { rows: { cells: Record<string, unknown> }[] } };
    badCell.table.rows[0]!.cells.debit = { amount: '1.00' };
    expect(financialStatementViewSchema.safeParse(badCell).success).toBe(false);
  });
});

describe('snapshot version list (GET /statements/snapshots/:month)', () => {
  const version = (over: Record<string, unknown> = {}) => ({
    version: 1,
    createdAt: AT,
    byEmpId: 'ACV-0003',
    source: 'close',
    current: true,
    supersededAt: null,
    verified: true,
    types: [...FINANCIAL_STATEMENT_TYPES],
    ...over,
  });

  it('accepts a month with a superseded first version and a current second version', () => {
    const list = {
      month: '2026-07',
      versions: [version({ version: 2 }), version({ version: 1, current: false, supersededAt: '2026-12-03T05:00:00.000Z' })],
    };
    expect(financialStatementSnapshotListViewSchema.safeParse(list).success).toBe(true);
  });

  it('accepts a backfilled version with no known approver, and a month with no versions', () => {
    expect(financialStatementSnapshotListViewSchema.safeParse({ month: '2026-07', versions: [version({ source: 'backfill', byEmpId: null })] }).success).toBe(true);
    expect(financialStatementSnapshotListViewSchema.safeParse({ month: '2026-07', versions: [] }).success).toBe(true);
  });

  it('refuses a bad month, version, source, Emp-ID or statement type', () => {
    expect(financialStatementSnapshotListViewSchema.safeParse({ month: '2026-7', versions: [] }).success).toBe(false);
    expect(financialStatementSnapshotListViewSchema.safeParse({ month: '2026-07', versions: [version({ version: 0 })] }).success).toBe(false);
    expect(financialStatementSnapshotListViewSchema.safeParse({ month: '2026-07', versions: [version({ source: 'manual' })] }).success).toBe(false);
    expect(financialStatementSnapshotListViewSchema.safeParse({ month: '2026-07', versions: [version({ byEmpId: 'director' })] }).success).toBe(false);
    expect(financialStatementSnapshotListViewSchema.safeParse({ month: '2026-07', versions: [version({ types: ['trial-balance'] })] }).success).toBe(false);
    expect(financialStatementSnapshotListViewSchema.safeParse({ month: '2026-07', versions: [version({ verified: 'yes' })] }).success).toBe(false);
  });
});

// ------------------------------------------------------------------------------------------------------------ audit details

describe('audit details never hold amounts (design 6.3, RECONCILIATION B30)', () => {
  const final = { sha256: SHA, checksPassed: [FINANCIAL_STATEMENT_CHECK_LABELS['balance-sheet']], count: 1 };
  const snapshot = { month: '2026-07', version: 1, types: [...FINANCIAL_STATEMENT_TYPES], allChecksPass: true, closedByEmpId: 'ACV-0003' };
  const exported = { format: 'csv', rows: 42, currency: 'PKR', status: 'draft' };

  it('accepts the shapes the design describes', () => {
    expect(financialStatementFinalAuditDetailsSchema.safeParse(final).success).toBe(true);
    expect(financialStatementSnapshotAuditDetailsSchema.safeParse(snapshot).success).toBe(true);
    expect(financialStatementSnapshotAuditDetailsSchema.safeParse({ ...snapshot, closedByEmpId: null, allChecksPass: false }).success).toBe(true);
    expect(financialStatementExportAuditDetailsSchema.safeParse(exported).success).toBe(true);
    expect(financialStatementExportAuditDetailsSchema.safeParse({ ...exported, format: 'html', status: 'final', currency: 'USD' }).success).toBe(true);
  });

  it('refuses a field that carries an amount, a figure or a check side', () => {
    const extras: Record<string, unknown>[] = [
      { amount: '1250.00' },
      { totalAssets: '2468500.00' },
      { netProfit: '408500.00' },
      { checks: [{ label: 'x', left: { label: 'a', amount: '1.00' }, right: { label: 'b', amount: '1.00' }, pass: true }] },
      { left: '1.00', right: '1.00' },
      { content: { sections: [] } },
    ];
    for (const extra of extras) {
      expect(financialStatementFinalAuditDetailsSchema.safeParse({ ...final, ...extra }).success).toBe(false);
      expect(financialStatementSnapshotAuditDetailsSchema.safeParse({ ...snapshot, ...extra }).success).toBe(false);
      expect(financialStatementExportAuditDetailsSchema.safeParse({ ...exported, ...extra }).success).toBe(false);
    }
  });

  it('refuses the old marked-final shape that carried left and right amounts', () => {
    expect(financialStatementFinalAuditDetailsSchema.safeParse({ sha256: SHA, checks: [{ left: { amount: '1.00' }, right: { amount: '1.00' } }] }).success).toBe(false);
  });

  it('refuses wrong values: a short hash, a negative count, an unknown format, a UUID instead of an Emp-ID', () => {
    expect(financialStatementFinalAuditDetailsSchema.safeParse({ ...final, sha256: 'abc' }).success).toBe(false);
    expect(financialStatementFinalAuditDetailsSchema.safeParse({ ...final, count: -1 }).success).toBe(false);
    expect(financialStatementFinalAuditDetailsSchema.safeParse({ ...final, count: 1.5 }).success).toBe(false);
    expect(financialStatementFinalAuditDetailsSchema.safeParse({ ...final, checksPassed: [''] }).success).toBe(false);
    expect(financialStatementSnapshotAuditDetailsSchema.safeParse({ ...snapshot, closedByEmpId: ACCOUNT_ID }).success).toBe(false);
    expect(financialStatementSnapshotAuditDetailsSchema.safeParse({ ...snapshot, types: [] }).success).toBe(false);
    expect(financialStatementSnapshotAuditDetailsSchema.safeParse({ ...snapshot, month: '2026-7' }).success).toBe(false);
    expect(financialStatementExportAuditDetailsSchema.safeParse({ ...exported, format: 'pdf' }).success).toBe(false);
    expect(financialStatementExportAuditDetailsSchema.safeParse({ ...exported, rows: 1.5 }).success).toBe(false);
  });

  it('has no field whose name could hold a figure', () => {
    const figure = /amount|total|balance|left|right|profit|revenue|income|cash|figure|content/i;
    for (const schema of [financialStatementFinalAuditDetailsSchema, financialStatementSnapshotAuditDetailsSchema, financialStatementExportAuditDetailsSchema]) {
      for (const key of Object.keys(schema.shape)) expect(key).not.toMatch(figure);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------- changePercent

describe('changePercent', () => {
  it("gives the design's golden numbers (4.11)", () => {
    expect(changePercent('2468500.00', '1400000.00')).toBe('+76.3');
    expect(changePercent('-4500.00', '413000.00')).toBe('-101.1');
    expect(changePercent('100.00', '-50.00')).toBe('+300.0');
  });

  it('is null for any amount against zero, whatever the sign or the spelling of zero', () => {
    expect(changePercent('500000.00', '0.00')).toBeNull();
    expect(changePercent('0.00', '0.00')).toBeNull();
    expect(changePercent('-5.00', '0.00')).toBeNull();
    expect(changePercent('5', '0')).toBeNull();
    expect(changePercent('5', '0.000000')).toBeNull();
    expect(changePercent('5', '-0.00')).toBeNull();
    expect(changePercent('5', '+0')).toBeNull();
  });

  it('divides by the absolute value of a negative base', () => {
    expect(changePercent('-50.00', '100.00')).toBe('-150.0');
    expect(changePercent('-100.00', '-50.00')).toBe('-100.0');
    expect(changePercent('-50.00', '-100.00')).toBe('+50.0');
    expect(changePercent('0.00', '-50.00')).toBe('+100.0');
    expect(changePercent('0.00', '413000.00')).toBe('-100.0');
  });

  it('rounds to one decimal, halves away from zero, in both directions', () => {
    expect(changePercent('17', '16')).toBe('+6.3'); // 6.25 exactly
    expect(changePercent('15', '16')).toBe('-6.3'); // -6.25 exactly
    expect(changePercent('17', '-16')).toBe('+206.3'); // (17 + 16) / 16 = 206.25
    expect(changePercent('1.0005', '1')).toBe('+0.1'); // 0.05
    expect(changePercent('0.9995', '1')).toBe('-0.1'); // -0.05
    expect(changePercent('2', '3')).toBe('-33.3');
    expect(changePercent('1', '3')).toBe('-66.7');
    expect(changePercent('4', '3')).toBe('+33.3');
    expect(changePercent('5', '3')).toBe('+66.7');
  });

  it('never prints a negative zero', () => {
    expect(changePercent('1.0004', '1')).toBe('+0.0');
    expect(changePercent('0.9996', '1')).toBe('+0.0');
    expect(changePercent('100.00', '100.00')).toBe('+0.0');
    expect(changePercent('-100.00', '-100.00')).toBe('+0.0');
  });

  it('ignores trailing zeros and the number of decimals', () => {
    for (const [a, b] of [['1250.00', '1000.00'], ['1250', '1000'], ['1250.0', '1000.000000'], ['+1250.00', '+1000.00']]) expect(changePercent(a!, b!)).toBe('+25.0');
    expect(changePercent('100.000000', '50')).toBe('+100.0');
    expect(changePercent('0.10', '0.1')).toBe('+0.0');
    expect(changePercent('00012.50', '10')).toBe('+25.0');
  });

  it('works on money far beyond what a float holds', () => {
    const big = '123456789012345678901234567890.00';
    expect(changePercent(big, big)).toBe('+0.0');
    expect(changePercent('246913578024691357802469135780.00', big)).toBe('+100.0');
    expect(changePercent('123456789012345678901234567891.00', big)).toBe('+0.0'); // 8e-29 percent
    expect(changePercent('0.00', big)).toBe('-100.0');
    // 9007199254740993 is 2^53 + 1: a float cannot tell it from 2^53
    expect(changePercent('9007199254740993.00', '9007199254740992.00')).toBe('+0.0');
    expect(changePercent('18014398509481986.00', '9007199254740993.00')).toBe('+100.0');
    // a huge amount against one cent: (10^30 - 0.01) / 0.01 * 100 = 10^34 - 100
    expect(changePercent('1000000000000000000000000000000', '0.01')).toBe(`+${(10n ** 34n - 100n).toString()}.0`);
  });

  it('keeps the same answer when both amounts are shown in another currency at one rate (the rounding of 4.12 aside)', () => {
    // total assets 2,468,500.00 against 1,400,000.00 in USD at 281.00 (8,784.70 against 4,982.21): the same one decimal
    expect(changePercent('8784.70', '4982.21')).toBe(changePercent('2468500.00', '1400000.00'));
  });

  describe('with a minimum base (KPI cards use 0.50)', () => {
    it('returns null when the absolute base is below the minimum', () => {
      expect(changePercent('5', '0.20', '0.50')).toBeNull();
      expect(changePercent('5', '0.49', '0.50')).toBeNull();
      expect(changePercent('5', '-0.49', '0.50')).toBeNull();
      expect(changePercent('5', '0.00', '0.50')).toBeNull();
      expect(changePercent('5', '0.4999999', CHANGE_PERCENT_KPI_MIN_BASE)).toBeNull();
    });

    it('computes when the base equals or exceeds the minimum, whatever its sign', () => {
      expect(changePercent('5', '0.50', '0.50')).toBe('+900.0');
      expect(changePercent('5', '0.5', '0.50')).toBe('+900.0');
      expect(changePercent('5', '0.51', '0.50')).toBe('+880.4');
      expect(changePercent('5', '-0.50', '0.50')).toBe('+1100.0');
      expect(changePercent('12500', '10000', CHANGE_PERCENT_KPI_MIN_BASE)).toBe('+25.0');
    });

    it('computes the same small base when the minimum is the default 0', () => {
      expect(changePercent('5', '0.20')).toBe('+2400.0');
      expect(changePercent('5', '0.20', '0')).toBe('+2400.0');
      expect(changePercent('5', '0.20', '0.00')).toBe('+2400.0');
    });

    it('accepts a minimum with more decimals than the amounts', () => {
      expect(changePercent('2', '1', '1.000000')).toBe('+100.0');
      expect(changePercent('2', '0.999999', '1.000000')).toBeNull();
    });
  });

  describe('bad input is a bug in the caller, so it throws', () => {
    it('refuses text that is not a decimal number', () => {
      for (const bad of ['', ' ', '1,000.00', '1e3', '.5', '5.', 'abc', '--5', '+-5', ' 5', '5 ', '−5', '5%', '(5.00)', 'NaN', 'Infinity', '0x10']) {
        expect(() => changePercent(bad, '100.00')).toThrow(RangeError);
        expect(() => changePercent('100.00', bad)).toThrow(RangeError);
        expect(() => changePercent('100.00', '50.00', bad)).toThrow(RangeError);
      }
    });

    it('refuses a value that is not text, and a negative minimum', () => {
      expect(() => changePercent(5 as unknown as string, '1')).toThrow(RangeError);
      expect(() => changePercent('5', undefined as unknown as string)).toThrow(RangeError);
      expect(() => changePercent('5', null as unknown as string)).toThrow(RangeError);
      expect(() => changePercent('5', '1', '-0.50')).toThrow(RangeError);
    });
  });

  it('agrees with ordinary floating-point arithmetic on 5,000 random amounts, except on exact halves', () => {
    let seed = 20261123;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const cents = () => Math.round((next() - 0.5) * 2 * 10 ** (2 + Math.floor(next() * 7)));
    const text = (c: number) => `${c < 0 ? '-' : ''}${Math.floor(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, '0')}`;
    let checked = 0;
    for (let i = 0; i < 5000; i++) {
      const now = cents();
      const before = cents();
      if (before === 0) continue;
      const tenths = ((now - before) / Math.abs(before)) * 1000;
      if (Math.abs(Math.abs(tenths % 1) - 0.5) < 1e-6) continue; // too close to an exact half for floats to decide
      const rounded = Math.round(Math.abs(tenths)) * Math.sign(tenths);
      const expected = `${rounded < 0 ? '-' : '+'}${(Math.abs(rounded) / 10).toFixed(1)}`;
      expect(changePercent(text(now), text(before))).toBe(expected);
      checked++;
    }
    expect(checked).toBeGreaterThan(4500);
  });
});

// ---------------------------------------------------------------------------------------------------------------- no clashes

/** Every name a contracts file exports, types and interfaces included (those do not exist at run time, so the source is read). */
function exportedNames(source: string): string[] {
  const names = new Set<string>();
  for (const m of source.matchAll(/^export\s+(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:const|let|var|function|class|enum|interface|type)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]!);
  for (const m of source.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const part of m[1]!.split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  return [...names];
}

describe('no name clashes with the other contracts files', () => {
  const dir = __dirname;
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'index.ts');
  const own = exportedNames(readFileSync(join(dir, 'statements.ts'), 'utf8'));

  it('reads this file and the others', () => {
    expect(files).toContain('ledger.ts');
    expect(files).toContain('statements.ts');
    expect(own.length).toBeGreaterThan(40);
    expect(own).toContain('changePercent');
    expect(own).toContain('FinancialStatementView'); // an interface-like type: found only because the source is read
  });

  it('exports no name that another contracts file exports', () => {
    const clashes: string[] = [];
    for (const file of files.filter((f) => f !== 'statements.ts')) {
      const others = new Set(exportedNames(readFileSync(join(dir, file), 'utf8')));
      for (const name of own) if (others.has(name)) clashes.push(`${name} (also in ${file})`);
    }
    expect(clashes).toEqual([]);
  });

  it('leaves the bank-statement names of ledger.ts alone', () => {
    const ledger = new Set(exportedNames(readFileSync(join(dir, 'ledger.ts'), 'utf8')));
    for (const name of ['statementQuerySchema', 'statementEntrySchema', 'StatementLineView', 'StatementImportResult']) expect(ledger.has(name)).toBe(true);
    for (const name of ['statementQuerySchema', 'statementEntrySchema', 'StatementLineView', 'StatementImportResult']) expect(own).not.toContain(name);
  });

  it('gives every name the Financial prefix, apart from changePercent and its KPI constant', () => {
    const allowed = /^(?:FinancialStatement|financialStatement|FINANCIAL_STATEMENT|FinancialReport|financialReport|FINANCIAL_REPORT)/;
    const odd = own.filter((n) => !allowed.test(n) && n !== 'changePercent' && n !== 'CHANGE_PERCENT_KPI_MIN_BASE');
    expect(odd).toEqual([]);
  });

  it('reaches the website and the server through index.ts: every run-time name is the same object there', () => {
    const names = Object.keys(statements);
    expect(names.length).toBeGreaterThan(30);
    const all = everything as Record<string, unknown>;
    for (const name of names) expect(all[name], name).toBe((statements as Record<string, unknown>)[name]);
  });
});

// ---------------------------------------------------------------------------------------------------------------- statement roles

describe('the statement role of a ledger account (Module 10, task A1)', () => {
  /** The design table of 3.2 as plain text: asset, liability, equity, income, expense (fx once). */
  const DESIGN_ORDER = [
    'cash', 'receivable', 'prepayment', 'tax_asset', 'other_asset', 'fixed_asset', 'accumulated_depreciation',
    'payable', 'salary_payable', 'tax_payable', 'accrued', 'customer_advance', 'other_liability', 'loan',
    'share_capital', 'retained_earnings', 'dividends', 'other_equity',
    'revenue', 'other_income', 'fx',
    'expense', 'depreciation', 'finance_cost',
  ];
  const account = { code: '1500', name: 'Computers and equipment', group: 'asset' as const, currency: 'PKR' as const };

  it('lists the 24 roles once, in the order of the design table', () => {
    expect([...FINANCIAL_STATEMENT_ROLES]).toEqual(DESIGN_ORDER);
    expect(new Set(FINANCIAL_STATEMENT_ROLES).size).toBe(24);
  });

  it('the role schema accepts each of the 24 and nothing else (OCI is a flag, not a role)', () => {
    for (const role of DESIGN_ORDER) expect(financialStatementRoleSchema.safeParse(role).success, role).toBe(true);
    for (const bad of ['', 'Cash', 'oci', 'cash_flow', ' cash', null, undefined, 3]) expect(financialStatementRoleSchema.safeParse(bad).success, String(bad)).toBe(false);
  });

  it('createAccountSchema takes an optional, nullable role and keeps it', () => {
    expect(createAccountSchema.parse({ ...account }).statementRole).toBeUndefined();
    expect(createAccountSchema.parse({ ...account, statementRole: 'fixed_asset' }).statementRole).toBe('fixed_asset');
    expect(createAccountSchema.parse({ ...account, statementRole: null }).statementRole).toBeNull();
    expect(createAccountSchema.safeParse({ ...account, statementRole: 'oci' }).success).toBe(false);
    // The role does not replace the other rules: the code still has to start with the digit of the group.
    expect(createAccountSchema.safeParse({ ...account, code: '2500', statementRole: 'fixed_asset' }).success).toBe(false);
  });

  it('updateAccountSchema takes an optional, nullable role next to the reason', () => {
    expect(updateAccountSchema.parse({ reason: 'Accountant review of the chart' }).statementRole).toBeUndefined();
    expect(updateAccountSchema.parse({ statementRole: 'loan', reason: 'Accountant review of the chart' }).statementRole).toBe('loan');
    expect(updateAccountSchema.parse({ statementRole: null, reason: 'Accountant review of the chart' }).statementRole).toBeNull();
    expect(updateAccountSchema.safeParse({ statementRole: 'banana', reason: 'Accountant review of the chart' }).success).toBe(false);
    expect(updateAccountSchema.safeParse({ statementRole: 'loan' }).success).toBe(false); // a reason is still required
  });
});
