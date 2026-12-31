import { z } from 'zod';
import { empIdSchema } from './events';
import { currencySchema, daySchema, monthSchema } from './shared';

/**
 * Module 10 contracts: the financial statements and reports (requests, views, checks, mark-final, snapshots, audit details).
 *
 * Owner: the Module 10 contracts task (A4). Other tracks read this file; they never edit it. Design: `m10-design.md` sections 4.11,
 * 4.12, 4.13, 5 and 6.3 (and RECONCILIATION A.2 to A.6, B17 and B18).
 *
 * Names exported here must not clash with another contracts file: ledger.ts already exports `statementQuerySchema` and
 * `StatementLineView` (bank statements), so every name here starts with `FinancialStatement` / `financialStatement` /
 * `FINANCIAL_STATEMENT`, `FinancialReport` / `financialReport` / `FINANCIAL_REPORT`, or is `changePercent` /
 * `CHANGE_PERCENT_KPI_MIN_BASE`. A test in statements.test.ts pins this.
 *
 * Money is a decimal STRING with two decimals ("2468500.00", "-4500.00"), never a float. A heading line carries the empty
 * string. All dates are Pakistan calendar days, 'YYYY-MM-DD'.
 */

// ----------------------------------------------------------------------------------------------------------------- constants

/** The five statements (`GET /statements/:type`); only these can be marked final and only these get a month-close snapshot. */
export const FINANCIAL_STATEMENT_TYPES = ['balance-sheet', 'income', 'cash-flow', 'equity', 'comprehensive'] as const;
/** The six reports (`GET /reports/:type`). */
export const FINANCIAL_REPORT_TYPES = ['trial-balance', 'general-ledger', 'ar-aging', 'ap-due', 'profit-by-project', 'tax-payable'] as const;
/** Every value of `FinancialStatementView.type`. */
export const FINANCIAL_STATEMENT_VIEW_TYPES = [...FINANCIAL_STATEMENT_TYPES, ...FINANCIAL_REPORT_TYPES] as const;

export const financialStatementTypeSchema = z.enum(FINANCIAL_STATEMENT_TYPES);
export type FinancialStatementType = z.infer<typeof financialStatementTypeSchema>;
export const financialReportTypeSchema = z.enum(FINANCIAL_REPORT_TYPES);
export type FinancialReportType = z.infer<typeof financialReportTypeSchema>;
export const financialStatementViewTypeSchema = z.enum(FINANCIAL_STATEMENT_VIEW_TYPES);
export type FinancialStatementViewType = z.infer<typeof financialStatementViewTypeSchema>;

/**
 * The built-in check of each statement, by the exact label the screen shows (design 4.10). Five statements and the trial balance
 * have one; the other five reports have none (`checks: []`). The two sides of a check (left and right) are labelled by the server.
 */
export const FINANCIAL_STATEMENT_CHECK_LABELS = {
  'balance-sheet': 'Assets must equal liabilities plus equity',
  income: 'Profit must equal the current-year profit in equity',
  'cash-flow': 'Closing cash must equal cash and bank on the balance sheet',
  equity: 'Closing equity must equal equity on the balance sheet',
  comprehensive: 'Net profit must match the income statement',
  'trial-balance': 'Total debits must equal total credits',
} as const satisfies Partial<Record<FinancialStatementViewType, string>>;

/** Warnings that do not block by themselves (design 4.10). */
export const FINANCIAL_STATEMENT_WARNING_CODES = ['unmapped_account', 'usd_not_revalued'] as const;
export const financialStatementWarningCodeSchema = z.enum(FINANCIAL_STATEMENT_WARNING_CODES);
export type FinancialStatementWarningCode = z.infer<typeof financialStatementWarningCodeSchema>;

/** Where the figures come from: live books (draft), a closed-month snapshot, or a statement the Director marked final (design 4.13). */
export const FINANCIAL_STATEMENT_STATUSES = ['draft', 'final', 'snapshot'] as const;
export const financialStatementStatusSchema = z.enum(FINANCIAL_STATEMENT_STATUSES);
export type FinancialStatementStatus = z.infer<typeof financialStatementStatusSchema>;

/** The longest range a request may cover: 3,660 days between `from` and `to` (design 5.1). */
export const FINANCIAL_STATEMENT_MAX_RANGE_DAYS = 3660;

/**
 * The 24 statement roles of a ledger account (`ledger_accounts.statement_role`, enum `account_statement_role`): what the account IS,
 * in the order of the design table (asset, liability, equity, income, expense; `fx` fits income and expense). Defined once here;
 * `ledger.ts` imports it for the account requests and views. The server side (`statements/rules/statement-roles.ts`), the Prisma
 * enum and the migration carry the same list, and a test compares all of them. Which role fits which group is the server's rule
 * (`400 role_group_mismatch`, and a database check), not part of this list.
 */
export const FINANCIAL_STATEMENT_ROLES = [
  'cash',
  'receivable',
  'prepayment',
  'tax_asset',
  'other_asset',
  'fixed_asset',
  'accumulated_depreciation',
  'payable',
  'salary_payable',
  'tax_payable',
  'accrued',
  'customer_advance',
  'other_liability',
  'loan',
  'share_capital',
  'retained_earnings',
  'dividends',
  'other_equity',
  'revenue',
  'other_income',
  'fx',
  'expense',
  'depreciation',
  'finance_cost',
] as const;
export const financialStatementRoleSchema = z.enum(FINANCIAL_STATEMENT_ROLES);
export type FinancialStatementRole = z.infer<typeof financialStatementRoleSchema>;

/** Where a snapshot came from: a month close, or the backfill job for a month closed before snapshots existed (design 6.4). */
export const financialStatementSnapshotSourceSchema = z.enum(['close', 'backfill']);

/** Export formats: CSV, or the printable page the browser saves as PDF (decision D15: no PDF or Excel library). */
export const financialStatementExportFormatSchema = z.enum(['csv', 'html']);
export type FinancialStatementExportFormat = z.infer<typeof financialStatementExportFormatSchema>;

// ------------------------------------------------------------------------------------------------------------------ requests

/** Query strings arrive as text; an empty value means "not given". */
const queryField = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === '' || v === null ? undefined : v), schema);

/** Whole days from one 'YYYY-MM-DD' to another, by calendar (no time zone, no daylight saving). Both are already valid days. */
function daysBetween(from: string, to: string): number {
  const at = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
  return Math.round((at(to) - at(from)) / 86_400_000);
}

/** `from <= to` and at most FINANCIAL_STATEMENT_MAX_RANGE_DAYS apart (the server answers 400 `invalid_range` for the same cases). */
function withValidRange<T extends z.ZodType<{ from: string; to: string }>>(schema: T) {
  return schema
    .refine((v) => v.from <= v.to, { path: ['to'], message: 'The range ends before it starts' })
    .refine((v) => v.from > v.to || daysBetween(v.from, v.to) <= FINANCIAL_STATEMENT_MAX_RANGE_DAYS, {
      path: ['to'],
      message: `The range is longer than ${FINANCIAL_STATEMENT_MAX_RANGE_DAYS} days`,
    });
}

/** The fields every statement and report request shares (design 5.1). */
const rangeShape = {
  from: daySchema,
  /** As-at types (balance sheet, trial balance, unpaid invoices, bills to pay) use `to`; `from` is still required (it drives compare). */
  to: daySchema,
  currency: queryField(currencySchema.default('PKR')),
  /** `?compare=true` adds the previous period (design 4.11). Reports take no compare column and ignore it. */
  compare: queryField(z.enum(['true', 'false']).transform((v) => v === 'true').default(false)),
  /** A snapshot version of a whole closed month (design 3.5). Missing = the current one, or live figures. */
  version: queryField(
    z
      .string()
      .regex(/^[1-9]\d{0,3}$/, 'A version is a whole number from 1')
      .transform(Number)
      .optional(),
  ),
};
/** `GET /reports/:type` adds these two. */
const reportShape = {
  /** The general ledger needs it (the server answers 400 `account_required` without). */
  accountId: queryField(z.uuid().optional()),
  /** Profit report: by project (default) or by client. */
  by: queryField(z.enum(['project', 'client']).default('project')),
};
/** Export adds the file format; CSV is the default. */
const exportShape = { format: queryField(financialStatementExportFormatSchema.default('csv')) };

/** `GET /statements/:type` path. */
export const financialStatementParamsSchema = z.object({ type: financialStatementTypeSchema });
/** `GET /reports/:type` path. */
export const financialReportParamsSchema = z.object({ type: financialReportTypeSchema });
/** `GET /statements/snapshots/:month` path. */
export const financialStatementSnapshotParamsSchema = z.object({ month: monthSchema });

/** `GET /statements/:type?from=&to=&currency=&compare=&version=` */
export const financialStatementQuerySchema = withValidRange(z.object(rangeShape));
export type FinancialStatementQuery = z.infer<typeof financialStatementQuerySchema>;

/** `GET /reports/:type?from=&to=&currency=&compare=&version=&accountId=&by=` */
export const financialReportQuerySchema = withValidRange(z.object({ ...rangeShape, ...reportShape }));
export type FinancialReportQuery = z.infer<typeof financialReportQuerySchema>;

/** `GET /statements/:type/export?...&format=csv|html` (needs confirm again, `statements.export`, level 1 to 3). */
export const financialStatementExportQuerySchema = withValidRange(z.object({ ...rangeShape, ...exportShape }));
export type FinancialStatementExportQuery = z.infer<typeof financialStatementExportQuerySchema>;

/** `GET /reports/:type/export?...&format=csv|html` */
export const financialReportExportQuerySchema = withValidRange(z.object({ ...rangeShape, ...reportShape, ...exportShape }));
export type FinancialReportExportQuery = z.infer<typeof financialReportExportQuerySchema>;

/** `POST /statements/:type/mark-final` body (the Director only, `finance.close_approve`; every month in the range closed, every check passing). */
export const financialStatementMarkFinalSchema = withValidRange(z.object({ from: daySchema, to: daySchema }));
export type FinancialStatementMarkFinalRequest = z.infer<typeof financialStatementMarkFinalSchema>;

// -------------------------------------------------------------------------------------------------------------------- views

/** A signed amount with exactly two decimals, as a string: "2468500.00", "-4500.00". */
export const financialStatementAmountSchema = z.string().regex(/^-?\d{1,15}\.\d{2}$/, 'An amount looks like 1250.00 or -1250.00');
/** Same, or the empty string a heading line carries. */
const lineAmountSchema = z.union([z.literal(''), financialStatementAmountSchema]);

export const financialStatementLineViewSchema = z.object({
  /** Stable key: `acc:<accountId>`, `hdr:<accountId>`, `eq:current-profit` and so on. The compare merge joins on it. */
  key: z.string().min(1),
  accountId: z.uuid().optional(),
  code: z.string().optional(),
  label: z.string(),
  depth: z.number().int().min(0),
  /** The empty string for a heading line. */
  amount: lineAmountSchema,
  /** The previous period (only when `compare` was asked for). `0.00` for a line that exists in one period only. */
  compareAmount: lineAmountSchema.optional(),
  isTotal: z.boolean().optional(),
  isSubtotal: z.boolean().optional(),
  note: z.string().optional(),
});
export type FinancialStatementLineView = z.infer<typeof financialStatementLineViewSchema>;

export const financialStatementSectionViewSchema = z.object({ title: z.string(), lines: z.array(financialStatementLineViewSchema) });
export type FinancialStatementSectionView = z.infer<typeof financialStatementSectionViewSchema>;

/** One side of a check: a label and an amount (PKR, or the display currency; `pass` is always decided in PKR). */
const checkSideSchema = z.object({ label: z.string(), amount: financialStatementAmountSchema });
export const financialStatementCheckViewSchema = z.object({ label: z.string(), left: checkSideSchema, right: checkSideSchema, pass: z.boolean() });
export type FinancialStatementCheckView = z.infer<typeof financialStatementCheckViewSchema>;

export const financialStatementWarningViewSchema = z.object({ code: financialStatementWarningCodeSchema, message: z.string(), accountId: z.uuid().optional() });
export type FinancialStatementWarningView = z.infer<typeof financialStatementWarningViewSchema>;

export const financialStatementColumnViewSchema = z.object({
  key: z.string().min(1),
  label: z.string(),
  align: z.enum(['left', 'right']).optional(),
  kind: z.enum(['money', 'text', 'date', 'mono', 'number', 'percent']).optional(),
});
export const financialStatementRowViewSchema = z.object({
  id: z.string().min(1),
  /** One cell per column key; money cells are decimal strings, counts are numbers. */
  cells: z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
  accountId: z.uuid().optional(),
  /** General ledger rows: the journal entry the row came from. */
  entryId: z.uuid().optional(),
  tone: z.enum(['danger', 'warning', 'muted']).optional(),
  isTotal: z.boolean().optional(),
});
export const financialStatementTableViewSchema = z.object({ columns: z.array(financialStatementColumnViewSchema), rows: z.array(financialStatementRowViewSchema) });
export type FinancialStatementTableView = z.infer<typeof financialStatementTableViewSchema>;

/** PKR for 1 USD with 6 decimals; "1.000000" for a PKR view. */
const rateViewSchema = z.string().regex(/^\d{1,9}\.\d{6}$/, 'A rate looks like 281.000000');

/**
 * The answer of `GET /statements/:type`, `GET /reports/:type` and `POST /statements/:type/mark-final` (design 5.4).
 * Statements fill `sections` and leave `table` out; reports fill `table` and send `sections: []`.
 */
export const financialStatementViewSchema = z.object({
  type: financialStatementViewTypeSchema,
  from: daySchema,
  to: daySchema,
  currency: currencySchema,
  rate: rateViewSchema,
  rateDate: daySchema.nullable(),
  compare: z.object({ from: daySchema, to: daySchema }).optional(),
  sections: z.array(financialStatementSectionViewSchema),
  table: financialStatementTableViewSchema.optional(),
  checks: z.array(financialStatementCheckViewSchema),
  warnings: z.array(financialStatementWarningViewSchema),
  status: financialStatementStatusSchema,
  snapshotAt: z.iso.datetime().optional(),
  snapshotVersion: z.number().int().min(1).optional(),
  /** A snapshot or final that a later reopen replaced; it is still shown when asked for by `version`. */
  superseded: z.boolean().optional(),
  /** Emp-ID of the Director who marked it final. */
  finalBy: empIdSchema.optional(),
  finalAt: z.iso.datetime().optional(),
  notice: z.string().optional(),
  integrity: z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/, 'A SHA-256 is 64 lowercase hex characters'), verified: z.boolean(), liveMatches: z.boolean().nullable() }).optional(),
  generatedAt: z.iso.datetime(),
  /** General ledger: which account is shown. */
  accountId: z.uuid().optional(),
});
export type FinancialStatementView = z.infer<typeof financialStatementViewSchema>;

/** One saved version of a month's five statements (`GET /statements/snapshots/:month`). */
export const financialStatementSnapshotVersionViewSchema = z.object({
  version: z.number().int().min(1),
  createdAt: z.iso.datetime(),
  /** The Director who approved the close; null for a backfill with no known approver. */
  byEmpId: empIdSchema.nullable(),
  source: financialStatementSnapshotSourceSchema,
  /** The version of the current close (the one a plain request for the month returns). */
  current: z.boolean(),
  /** When the next reopen of the month made this version out of date; null for the current one. */
  supersededAt: z.iso.datetime().nullable(),
  /** The stored SHA-256 matches the stored content. */
  verified: z.boolean(),
  types: z.array(financialStatementTypeSchema),
});
export type FinancialStatementSnapshotVersionView = z.infer<typeof financialStatementSnapshotVersionViewSchema>;

export const financialStatementSnapshotListViewSchema = z.object({ month: monthSchema, versions: z.array(financialStatementSnapshotVersionViewSchema) });
export type FinancialStatementSnapshotListView = z.infer<typeof financialStatementSnapshotListViewSchema>;

// ------------------------------------------------------------------------------------------------------------ audit details

/*
 * The `details` of the audit rows of this module (design 6.3 and RECONCILIATION B30): type, range, hashes, counts and labels
 * only. NEVER an amount. The objects are strict, so a field that is not listed (an amount, a left or right figure) is refused
 * instead of being dropped silently. The audit action names themselves are in the design (`statements.marked_final`,
 * `statements.snapshot_created`, `statements.snapshot_backfilled`, `statements.exported`) and are not repeated here.
 */

/** `statements.marked_final`. `count` is a whole number; the final service says what it counts. */
export const financialStatementFinalAuditDetailsSchema = z.strictObject({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** The labels of the checks that passed (`FINANCIAL_STATEMENT_CHECK_LABELS`), without their left and right amounts. */
  checksPassed: z.array(z.string().min(1).max(200)).max(10),
  count: z.number().int().min(0),
});

/** `statements.snapshot_created` (actor null; the consumer writes it). */
export const financialStatementSnapshotAuditDetailsSchema = z.strictObject({
  month: monthSchema,
  version: z.number().int().min(1),
  types: z.array(financialStatementTypeSchema).min(1).max(FINANCIAL_STATEMENT_TYPES.length),
  allChecksPass: z.boolean(),
  closedByEmpId: empIdSchema.nullable(),
});

/** `statements.exported`: the file's format, its row count, the display currency and the status of the figures. */
export const financialStatementExportAuditDetailsSchema = z.strictObject({
  format: financialStatementExportFormatSchema,
  rows: z.number().int().min(0),
  currency: currencySchema,
  status: financialStatementStatusSchema,
});

// --------------------------------------------------------------------------------------------------------- change percent

/** The smallest base a KPI card compares against: PKR 0.50 (RECONCILIATION B18). Statements use '0'. */
export const CHANGE_PERCENT_KPI_MIN_BASE = '0.50';

const DECIMAL = /^([+-]?)(\d+)(?:\.(\d+))?$/;

function toScaled(value: string, name: string): { units: bigint; scale: number } {
  const m = typeof value === 'string' ? DECIMAL.exec(value) : null;
  if (!m) throw new RangeError(`${name} must be a decimal string such as 1250.00, not ${JSON.stringify(value)}`);
  const fraction = m[3] ?? '';
  const units = BigInt(m[2] + fraction);
  return { units: m[1] === '-' ? -units : units, scale: fraction.length };
}

/**
 * The change from `before` to `now` as a percentage with one decimal and a sign, as text: "+76.3", "-101.1", "+0.0". The caller adds
 * the percent sign. It is one function for the screen, the CSV and the KPI cards, so they can never disagree (design 4.11,
 * RECONCILIATION B18).
 *
 *   (now - before) / |before| * 100, rounded to one decimal, halves away from zero.
 *
 *  - `null` when `before` is zero (an amount against 0.00 has no percentage; the screen shows a dash), or when `|before|` is below
 *    `minBase` (statements pass the default '0'; KPI cards pass CHANGE_PERCENT_KPI_MIN_BASE, '0.50'). A base equal to `minBase` counts.
 *  - A negative base divides by its absolute value, so 100.00 against -50.00 is "+300.0" (it went up) and -50.00 against 100.00 is "-150.0".
 *  - The sign is "+" or "-" (ASCII hyphen-minus, so a spreadsheet reads the CSV column as a number). A result that rounds to zero is
 *    "+0.0", never "-0.0".
 *  - Exact: decimal strings are read as whole numbers of their last decimal (BigInt), never as floats, so 8-digit and 30-digit
 *    amounts give the same answer on every machine. Any number of decimals is accepted; a leading "+" or "-" is allowed.
 *
 * It throws a RangeError for text that is not a decimal number (a bug in the caller, not a business case).
 *
 *   changePercent('2468500.00', '1400000.00') === '+76.3'
 *   changePercent('-4500.00', '413000.00')     === '-101.1'
 *   changePercent('100.00', '-50.00')          === '+300.0'
 *   changePercent('5.00', '0.00')              === null
 *   changePercent('5.00', '0.20', '0.50')      === null
 */
export function changePercent(now: string, before: string, minBase = '0'): string | null {
  const current = toScaled(now, 'now');
  const base = toScaled(before, 'before');
  const floor = toScaled(minBase, 'minBase');
  if (floor.units < 0n) throw new RangeError('minBase must not be negative');

  const scale = Math.max(current.scale, base.scale, floor.scale);
  const atScale = (x: { units: bigint; scale: number }) => x.units * 10n ** BigInt(scale - x.scale);
  const baseUnits = atScale(base);
  const absBase = baseUnits < 0n ? -baseUnits : baseUnits;
  if (absBase === 0n || absBase < atScale(floor)) return null;

  const diff = atScale(current) - baseUnits;
  const absDiff = diff < 0n ? -diff : diff;
  // tenths of a percent = |diff| * 100 * 10 / |base|, rounded half up on the absolute value (= half away from zero)
  const scaled = absDiff * 1000n;
  let tenths = scaled / absBase;
  if ((scaled % absBase) * 2n >= absBase) tenths += 1n;
  const sign = diff < 0n && tenths !== 0n ? '-' : '+';
  return `${sign}${tenths / 10n}.${tenths % 10n}`;
}

// ------------------------------------------------------------------------------------------------------------- edited copies

/**
 * An edited copy of a statement: the figures copied out, changed by hand, kept and deleted. It is a document only. The books, the
 * statements built from them, the final marks and the month snapshots are never touched. Copies are in PKR.
 * `GET|POST /statement-copies`, `GET|PATCH|DELETE /statement-copies/:id`, `GET /statement-copies/:id/export`.
 */
const financialStatementCopyLineSchema = z.strictObject({
  key: z.string().min(1).max(100),
  code: z.string().max(40).optional(),
  label: z.string().trim().min(1, 'Every line needs a name').max(200),
  depth: z.number().int().min(0).max(6),
  /** The empty string for a heading line. */
  amount: lineAmountSchema,
  compareAmount: lineAmountSchema.optional(),
  isTotal: z.boolean().optional(),
  isSubtotal: z.boolean().optional(),
  note: z.string().max(200).optional(),
});
export const financialStatementCopyContentSchema = z.strictObject({
  sections: z
    .array(z.strictObject({ title: z.string().trim().min(1, 'Every section needs a name').max(120), lines: z.array(financialStatementCopyLineSchema).max(300) }))
    .min(1)
    .max(20),
});
export type FinancialStatementCopyContent = z.infer<typeof financialStatementCopyContentSchema>;

const copyTitleSchema = z.string().trim().min(1, 'Give the copy a name').max(160);
const copyRangeSchema = withValidRange(z.object({ from: daySchema, to: daySchema }));

export const financialStatementCopyCreateSchema = z.strictObject({
  type: financialStatementTypeSchema,
  from: daySchema,
  to: daySchema,
  compare: copyRangeSchema.optional(),
  title: copyTitleSchema,
  content: financialStatementCopyContentSchema,
  autoTotals: z.boolean().default(true),
});
export type FinancialStatementCopyCreateRequest = z.input<typeof financialStatementCopyCreateSchema>;

/** `version` is the one that was opened: if someone else saved in between, the answer is 409 `version_conflict`. */
export const financialStatementCopyUpdateSchema = z.strictObject({
  title: copyTitleSchema,
  content: financialStatementCopyContentSchema,
  autoTotals: z.boolean(),
  version: z.number().int().min(1),
});
export type FinancialStatementCopyUpdateRequest = z.infer<typeof financialStatementCopyUpdateSchema>;

export const financialStatementCopyParamsSchema = z.object({ id: z.uuid() });
export const financialStatementCopyListQuerySchema = z.object({ type: queryField(financialStatementTypeSchema.optional()) });
export const financialStatementCopyExportQuerySchema = z.object({ format: queryField(financialStatementExportFormatSchema.default('csv')) });

export const financialStatementCopySummaryViewSchema = z.object({
  id: z.uuid(),
  type: financialStatementTypeSchema,
  from: daySchema,
  to: daySchema,
  title: z.string(),
  updatedByEmpId: empIdSchema.nullable(),
  updatedAt: z.iso.datetime(),
});
export type FinancialStatementCopySummaryView = z.infer<typeof financialStatementCopySummaryViewSchema>;

export const financialStatementCopyViewSchema = financialStatementCopySummaryViewSchema.extend({
  compare: z.object({ from: daySchema, to: daySchema }).optional(),
  content: financialStatementCopyContentSchema,
  autoTotals: z.boolean(),
  version: z.number().int().min(1),
  createdByEmpId: empIdSchema.nullable(),
  createdAt: z.iso.datetime(),
});
export type FinancialStatementCopyView = z.infer<typeof financialStatementCopyViewSchema>;
