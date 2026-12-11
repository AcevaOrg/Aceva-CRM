import { z } from 'zod';
import { empIdSchema } from './events';
import { accountGroupSchema, entryStatusSchema, journalSourceSchema, partyKindSchema, type EntryView } from './ledger';
import { MONEY_AGG_FNS, fromPaisa, sumMoney, toPaisa } from './money-math';
import { currencySchema, daySchema, decisionReasonSchema, monthSchema, positiveMoneySchema } from './shared';

/**
 * Module 11 contracts: the spreadsheet (ledger rows, saved views, CSV import, corrections) and the insight graphs (KPIs, series,
 * drill). Request schemas are validated by the server and the website; the `...View` schemas describe what the server answers.
 *
 * Owner: the Module 11 contracts task (B5). Other tracks read this file; they never edit it. Design: `m11-design.md` sections 4.1,
 * 4.4 to 4.7, 5, 7 and 9 (and RECONCILIATION A.2 to A.6, A.10, A.11, A.19, B6, B7, B16 to B19). The `EntryView` additions of design
 * 5.6 are in `ledger.ts`; the exact money math of the totals bar is in `money-math.ts`.
 *
 * Names exported here must not clash with another contracts file: every name starts with `Sheet` / `sheet` / `SHEET_` (the
 * spreadsheet) or `Insight` / `insight` / `INSIGHT_` (the graphs). ledger.ts already uses `Statement...`, `Profit...`, `Aging...`
 * and `Entry...`, statements.ts uses `FinancialStatement...`. A test in sheet.test.ts pins this.
 *
 * Money is a decimal STRING with exactly two decimals ("2468500.00", "-4500.00"), never a float. All dates are Pakistan calendar
 * days, 'YYYY-MM-DD'. AMOUNTS ARE PKR: the ledger base, every total, every export and every drill list. The graphs may show a USD
 * display figure on request, and then the answer carries `currency: 'USD'`, the `rate` (PKR for 1 USD, 6 decimals), its day
 * (`rateDate`) and `pkr`: the whole answer again in exact PKR. A PKR answer (the default) has the rate "1.000000", no `rateDate`
 * and `pkr: null`. Every USD figure is `round2(its PKR figure / rate)`, converted on its own, and the schemas check that. The drill
 * lists are the one exception: their lines are always PKR and the total is sent as `{ pkr, display }`.
 */

// ----------------------------------------------------------------------------------------------------------------- constants

/** Most lines the spreadsheet loads in one window. Above it `GET /ledger/rows` answers `400 too_many_rows` ("Narrow the dates"). */
export const SHEET_MAX_ROWS = 20_000;
/** Page size of `GET /ledger/rows`: the default and the largest one allowed (more is refused, not cut). */
export const SHEET_DEFAULT_PAGE_SIZE = 1000;
export const SHEET_MAX_PAGE_SIZE = 2000;
/** Most ids or Emp-IDs in one comma list of a filter. */
export const SHEET_FILTER_LIST_MAX = 50;
/** Longest search text (`q`). */
export const SHEET_SEARCH_MAX = 100;
/** Longest description of a line edit (the same limit as the entry composer). */
export const SHEET_DESCRIPTION_MAX = 300;

/** CSV import: at most 5,000 data rows and 2 MB per file (the bank statement import has the same limits). */
export const SHEET_IMPORT_MAX_ROWS = 5000;
export const SHEET_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
/** The multipart field that carries the file, on the preview and on the commit. */
export const SHEET_IMPORT_FILE_FIELD = 'file';

/** Saved views: 3 to 80 characters per name, 50 per owner, and a definition of at most 16 KB (the database check says the same). */
export const SHEET_VIEW_NAME_MIN = 3;
export const SHEET_VIEW_NAME_MAX = 80;
export const SHEET_VIEW_MAX_PER_OWNER = 50;
export const SHEET_VIEW_DEFINITION_MAX_BYTES = 16_384;
/** The grid's own column filters inside a view: at most 8 KB and four levels deep. */
export const SHEET_VIEW_FILTER_MODEL_MAX_BYTES = 8192;
export const SHEET_VIEW_FILTER_MODEL_MAX_DEPTH = 4;
export const SHEET_VIEW_MAX_SORT = 3;
export const SHEET_COLUMN_WIDTH_MIN = 40;
export const SHEET_COLUMN_WIDTH_MAX = 800;

/** A correction may change up to ten lines in one call. */
export const SHEET_CORRECTION_MAX_EDITS = 10;

/** The graphs: the longest range a request may cover (the same limit as the statements), the default length, and the drill list size. */
export const INSIGHT_MAX_RANGE_DAYS = 3660;
/** `from` and `to` missing on the series reads: the last six months up to today (the service fills them in). */
export const INSIGHT_DEFAULT_MONTHS = 6;
/** The most months a series can hold (3,660 days touch at most 122 calendar months). */
export const INSIGHT_MAX_MONTHS = 122;
/** Slices of the expense donut: the top N accounts and one "everything else" slice. */
export const INSIGHT_TOP_DEFAULT = 6;
export const INSIGHT_TOP_MAX = 12;
/** The drill list shows at most this many lines, newest first; its total is always the exact total, not the sum of the page. */
export const INSIGHT_DRILL_MAX_LINES = 1000;

/** Status filter of the spreadsheet. `in_books` (default) = posted, reversed originals included (they cancel out with their reversal). */
export const SHEET_STATUSES = ['in_books', 'all', 'draft', 'pending_approval', 'posted', 'rejected', 'reversed'] as const;
export const sheetStatusSchema = z.enum(SHEET_STATUSES);
export type SheetStatus = z.infer<typeof sheetStatusSchema>;

/**
 * Order of the rows. The design fixes "date, then entry number, then line number, newest first"; `date_asc` turns the whole order
 * round. The default is the design's order.
 */
export const SHEET_ROW_SORTS = ['date_desc', 'date_asc'] as const;
export const sheetRowSortSchema = z.enum(SHEET_ROW_SORTS);
export type SheetRowSort = z.infer<typeof sheetRowSortSchema>;

/** What an edit gesture on a row does (design 4.4). */
export const SHEET_EDIT_MODES = ['draft', 'correction', 'locked'] as const;
export const sheetEditModeSchema = z.enum(SHEET_EDIT_MODES);
export type SheetEditMode = z.infer<typeof sheetEditModeSchema>;

/** The columns of the grid; saved views name columns by these ids and no others. */
export const SHEET_COLUMN_IDS = [
  'lock',
  'date',
  'entryNumber',
  'account',
  'description',
  'client',
  'project',
  'employee',
  'debit',
  'credit',
  'baseDebit',
  'baseCredit',
  'currency',
  'status',
] as const;
export const sheetColumnIdSchema = z.enum(SHEET_COLUMN_IDS);
export type SheetColumnId = z.infer<typeof sheetColumnIdSchema>;
/** The four amount columns take any totals function; every other column takes only `count`. */
export const SHEET_AMOUNT_COLUMN_IDS = ['debit', 'credit', 'baseDebit', 'baseCredit'] as const;

/**
 * The relative periods a saved view can hold instead of fixed dates ("November expenses" saved with `this_month` does not go stale).
 * They map one to one onto the date helper of the backend (`common/finance-year.ts`, `datePresets`) and its copy in the frontend,
 * which resolve them (RECONCILIATION B17). The names are stored in saved views for good: never rename one. They are the names of
 * design 4.7; `this_finance_year` runs from the first day of the finance year to today (`financeYearToDate` of the helper).
 */
export const SHEET_RANGE_PRESETS = ['this_month', 'last_month', 'this_quarter', 'this_finance_year', 'last_12_months'] as const;
export const sheetRangePresetSchema = z.enum(SHEET_RANGE_PRESETS);
export type SheetRangePreset = z.infer<typeof sheetRangePresetSchema>;
/** The property of `datePresets()` each preset is read from. */
export const SHEET_RANGE_PRESET_HELPER_KEYS = {
  this_month: 'thisMonth',
  last_month: 'lastMonth',
  this_quarter: 'thisQuarter',
  this_finance_year: 'financeYearToDate',
  last_12_months: 'last12Months',
} as const satisfies Record<SheetRangePreset, string>;

/**
 * Every code an import error can carry: the design table of 4.6 (the file as a whole, one row, one entry) plus the codes the import
 * rules add for cases the table leaves open (a file that is not UTF-8, a repeated or unknown column, a ragged row, a row with no
 * account, an entry with no description, a huge entry).
 */
export const SHEET_IMPORT_ERROR_CODES = [
  // the file
  'no_file',
  'empty',
  'missing_columns',
  'duplicate_column',
  'unknown_column',
  'excel_not_supported',
  'not_utf8',
  'bad_quotes',
  'file_too_large',
  'too_many_rows',
  // one row
  'missing_ref',
  'bad_date',
  'missing_account',
  'unknown_account',
  'header_account',
  'account_archived',
  'currency_mismatch',
  'bad_amount',
  'both_sides',
  'no_side',
  'unknown_project',
  'text_too_long',
  'period_closed',
  'period_closing',
  'wrong_column_count',
  // one entry (the error is shown on every line of the entry)
  'unbalanced_entry',
  'too_few_lines',
  'too_many_lines',
  'mixed_header',
  'missing_description',
  'total_too_large',
  'duplicate_in_file',
  'duplicate_of_existing',
  /** The other lines of an entry that has an error carry this one: "Another line of this entry has an error". */
  'other_line_error',
] as const;
export const sheetImportErrorCodeSchema = z.enum(SHEET_IMPORT_ERROR_CODES);
export type SheetImportErrorCode = z.infer<typeof sheetImportErrorCodeSchema>;

/** What a drill-down can list (design 5.5 #18). `aging-bucket` lists invoices; every other kind lists ledger lines. */
export const INSIGHT_LINE_DRILL_KINDS = ['revenue-month', 'expense-month', 'profit-month', 'cash-month', 'expense-account', 'project', 'client'] as const;
export const INSIGHT_DRILL_KINDS = [...INSIGHT_LINE_DRILL_KINDS, 'aging-bucket'] as const;
export const insightDrillKindSchema = z.enum(INSIGHT_DRILL_KINDS);
export type InsightDrillKind = z.infer<typeof insightDrillKindSchema>;

/** M9's four aging buckets, by days since the issue date (design D7). */
export const INSIGHT_AGING_BUCKETS = ['0-30', '31-60', '61-90', '90+'] as const;
export const insightAgingBucketSchema = z.enum(INSIGHT_AGING_BUCKETS);
export type InsightAgingBucket = z.infer<typeof insightAgingBucketSchema>;

// ------------------------------------------------------------------------------------------------------------ small helpers

/** Query strings arrive as text; an empty (or blank) value means "not given". */
const queryField = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v), schema);

/**
 * A comma list in a query string ("a,b,c", or the same name repeated). Empty parts are dropped, the result has no duplicates and at
 * most SHEET_FILTER_LIST_MAX items; nothing given gives `undefined`. Each item must satisfy `item`.
 */
const queryList = <T extends z.ZodType>(item: T) =>
  z.preprocess(
    (v) => {
      if (v === undefined || v === null || v === '') return undefined;
      const parts = (Array.isArray(v) ? v : [v]).flatMap((x) => (typeof x === 'string' ? x.split(',') : [x]));
      const items = parts.map((x) => (typeof x === 'string' ? x.trim() : x)).filter((x) => x !== '');
      return items.length > 0 ? items : undefined;
    },
    z
      .array(item)
      .min(1)
      .max(SHEET_FILTER_LIST_MAX)
      .transform((items) => [...new Set(items)])
      .optional(),
  );

/**
 * Control characters, line and paragraph separators, zero-width marks and the characters that flip the writing direction. A NUL in a
 * text makes the database refuse the whole request (a 500), and the others hide what a name really says.
 */
function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f)) return true;
    if (c >= 0x200b && c <= 0x200f) return true;
    if (c === 0x2028 || c === 0x2029 || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff) return true;
  }
  return false;
}

const NO_CONTROL = { message: 'Remove line breaks and other control characters' };

/**
 * Text typed into a search box or a name box: trimmed, within the length, no control characters, and nothing that looks like markup
 * or a path (`<`, `>`, a backslash, `..`). A search text is only ever a bound parameter of a query and a name is only ever shown as
 * text, so none of this is the only line of defence; it keeps odd strings out of the audit log, the CSV and the URLs.
 */
const plainText = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !hasControlCharacter(v), NO_CONTROL)
    .refine((v) => !/[<>\\]/.test(v) && !v.includes('..'), { message: 'Remove < > \\ and ".." from the text' });

/** Whole days from one 'YYYY-MM-DD' to another, by calendar (no time zone, no daylight saving). Both are already valid days. */
function daysBetween(from: string, to: string): number {
  const at = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
  return Math.round((at(to) - at(from)) / 86_400_000);
}

/**
 * What is wrong with a range, if anything: `range_reversed` (`from` after `to`) or `range_too_long` (more than `maxDays` apart).
 * A missing end is not a problem here. The routes answer the first as `400 bad_range`. Exported so a route that validates the
 * fields without the range rule (as `z.object(schema.shape)` does) uses the same rule.
 */
export function sheetRangeProblem(range: { from?: string; to?: string }, maxDays?: number): 'range_reversed' | 'range_too_long' | null {
  const { from, to } = range;
  if (!from || !to) return null;
  if (from > to) return 'range_reversed';
  if (maxDays !== undefined && daysBetween(from, to) > maxDays) return 'range_too_long';
  return null;
}

function withSheetRange<T extends z.ZodType<{ from?: string; to?: string }>>(schema: T, maxDays?: number) {
  return schema
    .refine((v) => sheetRangeProblem(v) !== 'range_reversed', { path: ['to'], message: 'The range ends before it starts' })
    .refine((v) => sheetRangeProblem(v, maxDays) !== 'range_too_long', { path: ['to'], message: `The range is longer than ${maxDays} days` });
}

/** Size of a text in UTF-8 bytes (what the database counts with `octet_length`). */
function utf8Bytes(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && text.charCodeAt(i + 1) >= 0xdc00 && text.charCodeAt(i + 1) <= 0xdfff) {
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * A number as PostgreSQL prints it inside jsonb: the exact digits, never an exponent (jsonb keeps numbers as `numeric`, so `1e300`
 * prints as a 1 and 300 zeros and `1e-7` as 0.0000001). `String(n)` writes those two ranges with an exponent, which would make a
 * size check count a few characters where the database counts hundreds. Only for a finite number.
 */
export function sheetJsonbNumberText(n: number): string {
  const text = String(n);
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(text);
  if (!m) return text;
  const [, sign, whole, fraction = '', exponent] = m;
  const digits = whole + fraction;
  const point = whole.length + Number(exponent); // where the decimal point falls inside `digits`
  if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${'0'.repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/**
 * The text PostgreSQL prints for a jsonb value (`definition::text`): like JSON, plus a space after every `:` and `,`. Used only to
 * measure a size, so it never throws: a value JSON cannot hold (a BigInt, a function) counts as `null`, and anything deeper than 20
 * levels (a circular object) is cut off.
 */
function jsonbText(value: unknown, level = 0): string {
  if (level > 20) return 'null';
  if (Array.isArray(value)) return `[${value.map((item) => jsonbText(item, level + 1)).join(', ')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${JSON.stringify(k)}: ${jsonbText(v, level + 1)}`)
      .join(', ')}}`;
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? sheetJsonbNumberText(value) : 'null';
  if (typeof value === 'boolean') return String(value);
  return 'null';
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** Names that must never be a key of stored JSON. */
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * First problem in a piece of grid-filter JSON, or null: plain data only, at most SHEET_VIEW_FILTER_MODEL_MAX_DEPTH levels of
 * objects and lists (the top object is level 1), no control characters (a NUL would make the database refuse the whole request) and
 * no key that could reach an object's prototype.
 */
function jsonProblem(value: unknown, level: number): string | null {
  if (value === null || typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? null : 'Numbers in the grid filters must be finite';
  if (typeof value === 'string') return hasControlCharacter(value) ? 'A text in the grid filters has a control character' : null;
  if (Array.isArray(value)) {
    if (level > SHEET_VIEW_FILTER_MODEL_MAX_DEPTH) return `The grid filters go deeper than ${SHEET_VIEW_FILTER_MODEL_MAX_DEPTH} levels`;
    for (const item of value) {
      const problem = jsonProblem(item, level + 1);
      if (problem) return problem;
    }
    return null;
  }
  if (isPlainObject(value)) {
    if (level > SHEET_VIEW_FILTER_MODEL_MAX_DEPTH) return `The grid filters go deeper than ${SHEET_VIEW_FILTER_MODEL_MAX_DEPTH} levels`;
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key) || hasControlCharacter(key)) return `"${key.slice(0, 40)}" is not allowed as a name in the grid filters`;
      const problem = jsonProblem(item, level + 1);
      if (problem) return problem;
    }
    return null;
  }
  return 'Only plain data (text, numbers, true or false, lists and objects) is allowed in the grid filters';
}

function filterModelProblem(value: unknown): string | null {
  if (!isPlainObject(value)) return 'The grid filters must be an object';
  const problem = jsonProblem(value, 1);
  if (problem) return problem;
  if (utf8Bytes(jsonbText(value)) > SHEET_VIEW_FILTER_MODEL_MAX_BYTES) return `The grid filters are larger than ${SHEET_VIEW_FILTER_MODEL_MAX_BYTES} bytes`;
  return null;
}

/** Money views. Rows carry exactly two decimals and are never negative; the graphs' figures can be. */
const amount2 = z.string().regex(/^\d{1,15}\.\d{2}$/, 'An amount looks like 1250.00');
const signedAmount2 = z.string().regex(/^-?\d{1,15}\.\d{2}$/, 'An amount looks like 1250.00 or -1250.00');
/** PKR for 1 USD with six decimals; "1.000000" for PKR. */
const rate6 = z.string().regex(/^\d{1,9}\.\d{6}$/, 'A rate looks like 281.000000');
const countSchema = z.number().int().min(0);

const isUnique = (items: readonly unknown[]) => new Set(items).size === items.length;

// ------------------------------------------------------------------------------------------------------------ spreadsheet rows

/** The filters of `GET /ledger/rows` and of its CSV export. Names follow spec 9.11 (M9's own lists use `accountId`, `partyId`, `projectId`). */
const rowFilterShape = {
  /** First and last entry date, both optional (the screen always sends a range). */
  from: queryField(daySchema.optional()),
  to: queryField(daySchema.optional()),
  status: queryField(sheetStatusSchema.default('in_books')),
  /** Account ids, comma list. */
  account: queryList(z.uuid()),
  /** Client or vendor (party) ids, comma list. */
  client: queryList(z.uuid()),
  /** Project ids, comma list. */
  project: queryList(z.uuid()),
  /** Emp-IDs of the employee a line is tagged with, comma list. */
  emp: queryList(empIdSchema),
  /** Account group of the line. */
  group: queryField(accountGroupSchema.optional()),
  /**
   * A FILTER on the currency of the ENTRY (PKR lines or USD lines); missing means every line. It is not a display currency: the
   * grid shows both the entry-currency and the PKR amounts and every total is PKR.
   */
  currency: queryField(currencySchema.optional()),
  /** Search text: line or entry description, entry number, client name. */
  q: queryField(plainText(1, SHEET_SEARCH_MAX).optional()),
};

/**
 * `GET /ledger/rows?from&to&status&account&client&project&emp&group&currency&q&page&pageSize&sort`
 * Rows in the window: more than SHEET_MAX_ROWS answers `400 too_many_rows`; `from` after `to` answers `400 bad_range`.
 */
export const sheetRowsQuerySchema = withSheetRange(
  z.object({
    ...rowFilterShape,
    page: queryField(z.coerce.number().int().min(1).max(SHEET_MAX_ROWS).default(1)),
    pageSize: queryField(z.coerce.number().int().min(1).max(SHEET_MAX_PAGE_SIZE).default(SHEET_DEFAULT_PAGE_SIZE)),
    sort: queryField(sheetRowSortSchema.default('date_desc')),
  }),
);
export type SheetRowsQuery = z.infer<typeof sheetRowsQuerySchema>;

/** `GET /ledger/rows/export`: the same filters, no paging and no sort (`finance.export`, confirm again, CSV only). */
export const sheetExportQuerySchema = withSheetRange(z.object(rowFilterShape));
export type SheetExportQuery = z.infer<typeof sheetExportQuerySchema>;

/** `lockedReason` is the sentence the screen shows on a locked row; the other two modes have none. */
export const sheetRowViewSchema = z
  .object({
    /** The journal LINE id. */
    id: z.uuid(),
    entryId: z.uuid(),
    entryNumber: z.string().min(1).max(40),
    lineNo: z.number().int().min(1),
    date: daySchema,
    accountId: z.uuid(),
    accountCode: z.string().min(1).max(10),
    accountName: z.string(),
    group: accountGroupSchema,
    /** The line's description, else the entry's. */
    description: z.string(),
    partyId: z.uuid().nullable(),
    partyName: z.string().nullable(),
    partyKind: partyKindSchema.nullable(),
    projectId: z.uuid().nullable(),
    projectCode: z.string().nullable(),
    projectName: z.string().nullable(),
    empId: empIdSchema.nullable(),
    employeeName: z.string().nullable(),
    /** The currency of the entry. */
    currency: currencySchema,
    /** PKR for 1 unit of the entry currency, six decimals ("1.000000" for PKR). */
    exchangeRate: rate6,
    /** In the entry currency; the other side of the line is "0.00". */
    debit: amount2,
    credit: amount2,
    /** In PKR, the ledger base. */
    baseDebit: amount2,
    baseCredit: amount2,
    /** All five values: a posted entry with a posted reversal shows `reversed`. */
    status: entryStatusSchema,
    source: journalSourceSchema,
    editMode: sheetEditModeSchema,
    lockedReason: z.string().nullable(),
    /** A corrected copy: the number of the original it replaces. */
    correctsNumber: z.string().nullable(),
    /** A reversed original: the number of its reversal. */
    reversedByNumber: z.string().nullable(),
  })
  .superRefine((row, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if ((row.debit !== '0.00') === (row.credit !== '0.00')) issue('credit', 'A line has a debit or a credit: one of them is more than zero and the other is 0.00');
    if (row.currency === 'PKR') {
      if (row.exchangeRate !== '1.000000') issue('exchangeRate', 'A PKR line has the rate 1.000000');
      if (row.debit !== row.baseDebit || row.credit !== row.baseCredit) issue('baseDebit', 'A PKR line has the same amount in PKR');
    }
    if (row.editMode === 'locked' && !row.lockedReason) issue('lockedReason', 'A locked row says why');
    if (row.editMode !== 'locked' && row.lockedReason !== null) issue('lockedReason', 'Only a locked row has a locked reason');
    if (row.editMode === 'draft' && row.status !== 'draft') issue('editMode', 'Only a draft is edited in place');
    if (row.editMode === 'correction' && (row.status !== 'posted' || row.source !== 'manual')) issue('editMode', 'Only a posted manual entry is corrected');
  });
export type SheetRowView = z.infer<typeof sheetRowViewSchema>;

/** Totals of the WHOLE window (every page), in PKR (the base), plus the entry-currency totals per currency. */
export const sheetRowsTotalsViewSchema = z.object({
  /** The unit of `debit` and `credit`. */
  baseCurrency: z.literal('PKR'),
  lines: countSchema,
  debit: amount2,
  credit: amount2,
  /** Entry-currency sums: PKR lines in PKR, USD lines in USD. */
  byCurrency: z.array(z.object({ currency: currencySchema, debit: amount2, credit: amount2 })).max(2),
});
export type SheetRowsTotalsView = z.infer<typeof sheetRowsTotalsViewSchema>;

export const sheetRowsPageViewSchema = z
  .object({
    items: z.array(sheetRowViewSchema).max(SHEET_MAX_PAGE_SIZE),
    /** Rows in the window (all pages); never more than SHEET_MAX_ROWS (above that the answer is 400). */
    total: z.number().int().min(0).max(SHEET_MAX_ROWS),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1).max(SHEET_MAX_PAGE_SIZE),
    totals: sheetRowsTotalsViewSchema,
    /** The window can hold lines that are not posted yet (draft, waiting for approval, rejected). */
    includesUnposted: z.boolean(),
  })
  .superRefine((page, ctx) => {
    if (page.totals.lines !== page.total) ctx.addIssue({ code: 'custom', path: ['totals', 'lines'], message: 'totals.lines is the number of rows in the window' });
    if (page.items.length > page.pageSize) ctx.addIssue({ code: 'custom', path: ['items'], message: 'A page holds at most pageSize rows' });
  });
export type SheetRowsPage = z.infer<typeof sheetRowsPageViewSchema>;

// ------------------------------------------------------------------------------------------------------------- saved views

/** A view's name: 3 to 80 characters, plain text. */
export const sheetViewNameSchema = plainText(SHEET_VIEW_NAME_MIN, SHEET_VIEW_NAME_MAX);

/** A view id in a path: a database id, or `builtin:<key>` (the built-in views answer `409 built_in` to a change, not 400). */
export const sheetViewIdSchema = z.union([z.uuid(), z.string().regex(/^builtin:[a-z0-9_-]{1,40}$/, 'A built-in view id looks like builtin:usd_lines')]);
export const sheetViewParamsSchema = z.object({ id: sheetViewIdSchema });

/** A period: one of the relative presets, or two fixed days (`from` not after `to`). */
export const sheetViewRangeSchema = z.union([
  z.strictObject({ preset: sheetRangePresetSchema }),
  z.strictObject({ from: daySchema, to: daySchema }).refine((v) => v.from <= v.to, { path: ['to'], message: 'The range ends before it starts' }),
]);
export type SheetViewRange = z.infer<typeof sheetViewRangeSchema>;

/**
 * The toolbar filters of a view: ids, codes and settings only, never names or amounts, so sharing a view shares no figures.
 * Missing `status` means the books and a missing `range` means the finance year to date (the same defaults as the built-in views).
 */
export const sheetViewFiltersSchema = z.strictObject({
  status: sheetStatusSchema.default('in_books'),
  range: sheetViewRangeSchema.default({ preset: 'this_finance_year' }),
  account: z.array(z.uuid()).max(SHEET_FILTER_LIST_MAX).optional(),
  group: accountGroupSchema.optional(),
  client: z.array(z.uuid()).max(SHEET_FILTER_LIST_MAX).optional(),
  project: z.array(z.uuid()).max(SHEET_FILTER_LIST_MAX).optional(),
  emp: z.array(empIdSchema).max(SHEET_FILTER_LIST_MAX).optional(),
  currency: currencySchema.optional(),
  q: plainText(1, SHEET_SEARCH_MAX).optional(),
});

export const sheetViewSortSchema = z.strictObject({ colId: sheetColumnIdSchema, sort: z.enum(['asc', 'desc']) });

/** Width in pixels (a grid can report a fraction), frozen side and visibility of one column. */
export const sheetViewColumnStateSchema = z.strictObject({
  width: z.number().min(SHEET_COLUMN_WIDTH_MIN).max(SHEET_COLUMN_WIDTH_MAX).optional(),
  pinned: z.enum(['left', 'right']).optional(),
  hidden: z.boolean().optional(),
});

/** What the grid's own column filters are allowed to hold: see `filterModelProblem`. Output is the same object that came in. */
const sheetFilterModelSchema = z.custom<Record<string, unknown>>().superRefine((value, ctx) => {
  const problem = filterModelProblem(value);
  if (problem) ctx.addIssue({ code: 'custom', message: problem });
});

/**
 * The saved definition of a view (design 4.7). Strict: a key that is not listed is refused. `filters` (the books, finance year to
 * date), `sort`, `columns` and `totals` default to their empty or usual value. A `totals` function other than `count` is only allowed
 * on the four amount columns. The whole definition is at most SHEET_VIEW_DEFINITION_MAX_BYTES as the database will print it (jsonb
 * text, a little longer than compact JSON).
 */
export const sheetViewDefinitionSchema = z
  .strictObject({
    version: z.literal(1),
    filters: sheetViewFiltersSchema.default({ status: 'in_books', range: { preset: 'this_finance_year' } }),
    /** The grid's own column filters (AG Grid model), keyed by column id. */
    filterModel: sheetFilterModelSchema.optional(),
    sort: z.array(sheetViewSortSchema).max(SHEET_VIEW_MAX_SORT).default([]),
    columns: z.partialRecord(sheetColumnIdSchema, sheetViewColumnStateSchema).default({}),
    columnOrder: z.array(sheetColumnIdSchema).max(SHEET_COLUMN_IDS.length).optional(),
    /** The "formula" under each column: sum, avg, count, min or max. */
    totals: z.partialRecord(sheetColumnIdSchema, z.enum(MONEY_AGG_FNS)).default({}),
  })
  .superRefine((definition, ctx) => {
    if (!isUnique(definition.sort.map((s) => s.colId))) ctx.addIssue({ code: 'custom', path: ['sort'], message: 'A column can be sorted once' });
    if (definition.columnOrder && !isUnique(definition.columnOrder)) ctx.addIssue({ code: 'custom', path: ['columnOrder'], message: 'A column can be listed once' });
    const amountColumns: readonly string[] = SHEET_AMOUNT_COLUMN_IDS;
    for (const [column, fn] of Object.entries(definition.totals)) {
      if (fn !== 'count' && !amountColumns.includes(column)) {
        ctx.addIssue({ code: 'custom', path: ['totals', column], message: 'Only the four amount columns take sum, average, smallest or largest; this column takes count' });
      }
    }
    if (utf8Bytes(jsonbText(definition)) > SHEET_VIEW_DEFINITION_MAX_BYTES) {
      ctx.addIssue({ code: 'custom', message: `A saved view is larger than ${SHEET_VIEW_DEFINITION_MAX_BYTES} bytes` });
    }
  });
export type SheetViewDefinition = z.infer<typeof sheetViewDefinitionSchema>;

/** `POST /sheet/views`: private unless `shared` is true. `409 view_name_taken`, `409 view_limit` (50 per owner). */
export const sheetViewCreateSchema = z.object({
  name: sheetViewNameSchema,
  shared: z.boolean().default(false),
  definition: sheetViewDefinitionSchema,
});
export type SheetViewCreateRequest = z.infer<typeof sheetViewCreateSchema>;

/** `PATCH /sheet/views/:id` (the owner only): rename, share or unshare, replace the definition. At least one of the three. */
export const sheetViewUpdateSchema = z
  .object({
    name: sheetViewNameSchema.optional(),
    shared: z.boolean().optional(),
    definition: sheetViewDefinitionSchema.optional(),
  })
  .refine((v) => v.name !== undefined || v.shared !== undefined || v.definition !== undefined, { message: 'Change at least one of name, shared or definition' });
export type SheetViewUpdateRequest = z.infer<typeof sheetViewUpdateSchema>;

/** The share switch on its own (a `PATCH` with only `shared`). */
export const sheetViewShareSchema = z.object({ shared: z.boolean() });
export type SheetViewShareRequest = z.infer<typeof sheetViewShareSchema>;

/**
 * One entry of `GET /sheet/views`: built-ins first, then mine, then views others shared. A built-in has the id `builtin:<key>` and no
 * owner; `mine` says whether the caller may change or delete it.
 */
export const sheetSavedViewSchema = z
  .object({
    id: sheetViewIdSchema,
    name: z.string().min(1).max(SHEET_VIEW_NAME_MAX),
    definition: sheetViewDefinitionSchema,
    shared: z.boolean(),
    builtIn: z.boolean(),
    mine: z.boolean(),
    ownerEmpId: empIdSchema.nullable(),
    updatedAt: z.iso.datetime().nullable(),
  })
  .superRefine((view, ctx) => {
    if (view.builtIn !== view.id.startsWith('builtin:')) ctx.addIssue({ code: 'custom', path: ['builtIn'], message: 'A built-in view has an id that starts with builtin:' });
    if (view.builtIn && (view.mine || view.ownerEmpId !== null)) ctx.addIssue({ code: 'custom', path: ['mine'], message: 'A built-in view belongs to nobody' });
    if (!view.builtIn && view.ownerEmpId === null) ctx.addIssue({ code: 'custom', path: ['ownerEmpId'], message: 'A saved view has an owner' });
  });
export type SheetSavedView = z.infer<typeof sheetSavedViewSchema>;

// -------------------------------------------------------------------------------------------------------------------- import

/**
 * The file the multipart upload carries, as the server sees it (name and byte size): not empty, at most 2 MB, and a name without a
 * path, markup or control characters (a browser sends only the name, a crafted request can send anything).
 */
export const sheetImportFileSchema = z.object({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine((v) => !hasControlCharacter(v), NO_CONTROL)
    .refine((v) => !/[/\\<>:*?"|]/.test(v) && !v.includes('..'), { message: 'A file name has no folder, markup or wildcard characters' }),
  size: z.number().int().min(1, 'The file is empty').max(SHEET_IMPORT_MAX_BYTES, 'The file is larger than 2 MB'),
});
export type SheetImportFile = z.infer<typeof sheetImportFileSchema>;

/**
 * `POST /sheet/import/commit` text fields next to the file: `submit` ("true" or "false"; a real boolean is accepted too) also submits
 * each saved draft for approval. Nothing else is read: the server re-parses the file and never trusts rows sent by the browser.
 */
export const sheetImportCommitSchema = z.object({
  submit: queryField(
    z
      .preprocess((v) => (typeof v === 'boolean' ? String(v) : v), z.enum(['true', 'false']))
      .transform((v) => v === 'true')
      .default(false),
  ),
});
export type SheetImportCommitRequest = z.infer<typeof sheetImportCommitSchema>;

export const sheetImportErrorViewSchema = z.object({ code: sheetImportErrorCodeSchema, message: z.string().min(1) });
export type SheetImportErrorView = z.infer<typeof sheetImportErrorViewSchema>;

/** The 400 (or 413) answer to a file that cannot be read at all: the same `errors` list the rows carry. */
export const sheetImportRejectedBodySchema = z.object({
  statusCode: z.union([z.literal(400), z.literal(413)]),
  code: sheetImportErrorCodeSchema,
  message: z.string(),
  errors: z.array(sheetImportErrorViewSchema).min(1),
});
export type SheetImportRejectedBody = z.infer<typeof sheetImportRejectedBodySchema>;

/**
 * One data row of the file. Row numbers are spreadsheet row numbers (the header is row 1, the first data row is 2). The cells are
 * what the file said: a valid amount is normalised to two decimals ("1,250.00" becomes "1250.00"), an empty cell is the empty
 * string, anything else is shown as typed so the person can see what to fix. `accountName` is null when the account code does not
 * exist.
 */
export const sheetImportRowViewSchema = z.object({
  row: z.number().int().min(2),
  ref: z.string(),
  date: z.string(),
  accountCode: z.string(),
  accountName: z.string().nullable(),
  description: z.string(),
  debit: z.string(),
  credit: z.string(),
  /** The project CODE as typed (empty when the file has none). */
  project: z.string(),
  errors: z.array(sheetImportErrorViewSchema),
  ready: z.boolean(),
});
export type SheetImportRowView = z.infer<typeof sheetImportRowViewSchema>;

/**
 * Lines with the same `ref` form one entry. `rows` are the row numbers of its lines; `total` is the sum of its debits in PKR, or the
 * empty string when an amount of the entry could not be read.
 */
export const sheetImportEntryViewSchema = z.object({
  ref: z.string(),
  rows: z.array(z.number().int().min(2)).min(1),
  total: z.union([z.literal(''), amount2]),
  ready: z.boolean(),
});
export type SheetImportEntryView = z.infer<typeof sheetImportEntryViewSchema>;

/** `POST /sheet/import` (preview, saves nothing). */
export const sheetImportPreviewViewSchema = z
  .object({
    fileName: z.string().min(1),
    sha256: z.string().regex(/^[0-9a-f]{64}$/, 'A SHA-256 is 64 lowercase hex characters'),
    rowCount: countSchema.max(SHEET_IMPORT_MAX_ROWS),
    entryCount: countSchema,
    goodEntryCount: countSchema,
    goodRowCount: countSchema,
    errorRowCount: countSchema,
    rows: z.array(sheetImportRowViewSchema).max(SHEET_IMPORT_MAX_ROWS),
    entries: z.array(sheetImportEntryViewSchema).max(SHEET_IMPORT_MAX_ROWS),
  })
  .superRefine((view, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    const readyRows = view.rows.filter((r) => r.ready).length;
    if (view.rowCount !== view.rows.length) issue('rowCount', 'rowCount is the number of rows');
    if (view.entryCount !== view.entries.length) issue('entryCount', 'entryCount is the number of entries');
    if (view.goodRowCount !== readyRows) issue('goodRowCount', 'goodRowCount is the number of ready rows');
    if (view.errorRowCount !== view.rows.length - readyRows) issue('errorRowCount', 'errorRowCount is the number of rows that are not ready');
    if (view.goodEntryCount !== view.entries.filter((e) => e.ready).length) issue('goodEntryCount', 'goodEntryCount is the number of ready entries');
    const byRow = new Map<number, boolean>();
    view.rows.forEach((row, index) => {
      byRow.set(row.row, row.ready);
      if (row.ready !== (row.errors.length === 0)) ctx.addIssue({ code: 'custom', path: ['rows', index, 'ready'], message: 'A row is ready exactly when it has no errors' });
    });
    view.entries.forEach((entry, index) => {
      for (const rowNumber of entry.rows) {
        if (byRow.get(rowNumber) !== entry.ready) ctx.addIssue({ code: 'custom', path: ['entries', index, 'ready'], message: `Row ${rowNumber} must be as ready as its entry (an entry with an error is excluded as a whole)` });
      }
    });
  });
export type SheetImportPreviewView = z.infer<typeof sheetImportPreviewViewSchema>;

/**
 * `POST /sheet/import/commit`: the entries that were saved as drafts (`created`), the ones that were not (`skipped`, each with its
 * errors; the file is checked again at commit, so an entry that became invalid since the preview lands here), and whether the saved
 * drafts were also submitted for approval.
 */
export const sheetImportCommitViewSchema = z
  .object({
    batchId: z.uuid(),
    created: z.array(z.object({ ref: z.string(), id: z.uuid(), number: z.string().min(1).max(40) })).max(SHEET_IMPORT_MAX_ROWS),
    skipped: z.array(z.object({ ref: z.string(), errors: z.array(sheetImportErrorViewSchema).min(1) })).max(SHEET_IMPORT_MAX_ROWS),
    submitted: z.boolean(),
  })
  .superRefine((view, ctx) => {
    const created = view.created.map((c) => c.ref);
    const skipped = view.skipped.map((s) => s.ref);
    if (!isUnique(created)) ctx.addIssue({ code: 'custom', path: ['created'], message: 'An entry is saved once' });
    if (created.some((ref) => skipped.includes(ref))) ctx.addIssue({ code: 'custom', path: ['skipped'], message: 'An entry is saved or skipped, not both' });
  });
export type SheetImportCommitView = z.infer<typeof sheetImportCommitViewSchema>;

// ---------------------------------------------------------------------------------------------------------- edits and corrections

/** `:id` and `:lineId` of `PATCH /journal-entries/:id/lines/:lineId`. */
export const sheetLineParamsSchema = z.object({ id: z.uuid(), lineId: z.uuid() });
/** `:id` of `POST /journal-entries/:id/correction`. */
export const sheetEntryParamsSchema = z.object({ id: z.uuid() });

const lineDescriptionSchema = z
  .string()
  .trim()
  .max(SHEET_DESCRIPTION_MAX)
  .refine((v) => !hasControlCharacter(v), NO_CONTROL);

/**
 * What one edit can change on one line. A line has a debit or a credit, so the two are never edited together. `description` may be
 * empty or null: both clear the line's own text.
 */
const lineEditShape = {
  description: lineDescriptionSchema.nullable().optional(),
  /** In the ENTRY currency (a USD entry is edited in USD). Positive, at most two decimals. */
  debit: positiveMoneySchema.optional(),
  credit: positiveMoneySchema.optional(),
};
const hasAChange = (v: { description?: string | null; debit?: string; credit?: string }) => v.description !== undefined || v.debit !== undefined || v.credit !== undefined;
const notBothSides = (v: { debit?: string; credit?: string }) => v.debit === undefined || v.credit === undefined;

/**
 * `PATCH /journal-entries/:id/lines/:lineId`: a draft cell edit (the maker only, source manual, month open). Errors the server adds:
 * `wrong_side`, `needs_composer` (an amount change on an entry with three or more lines), `no_change`, `unbalanced_entry`.
 */
export const sheetLineEditSchema = z
  .object(lineEditShape)
  .refine(hasAChange, { message: 'Change the description, the debit or the credit' })
  .refine(notBothSides, { message: 'A line has a debit or a credit: change one of them' });
export type SheetLineEditRequest = z.infer<typeof sheetLineEditSchema>;

const correctionEditSchema = z
  .object({ lineId: z.uuid(), ...lineEditShape })
  .refine(hasAChange, { message: 'Change the description, the debit or the credit' })
  .refine(notBothSides, { message: 'A line has a debit or a credit: change one of them' });

/**
 * `POST /journal-entries/:id/correction`: two drafts in one step, a reversal and a corrected copy (design 5.4). `reason` (5 to 500
 * characters) is made up by the server when missing or null; `date` is an open-month day (default today in Pakistan); `submit` also
 * submits both drafts. One to ten edits, each on a different line.
 */
export const sheetCorrectionSchema = z
  .object({
    reason: decisionReasonSchema.refine((v) => !hasControlCharacter(v), NO_CONTROL).nullish(),
    date: daySchema.optional(),
    submit: z.boolean().default(false),
    edits: z.array(correctionEditSchema).min(1).max(SHEET_CORRECTION_MAX_EDITS),
  })
  .refine((v) => isUnique(v.edits.map((e) => e.lineId)), { path: ['edits'], message: 'Each line can be edited once in a correction' });
export type SheetCorrectionRequest = z.infer<typeof sheetCorrectionSchema>;

const sheetEntryRefSchema = z.object({ id: z.uuid(), number: z.string().min(1).max(40) });

/**
 * The answer of the correction: the original (posted) entry and the two new drafts, as full `EntryView`s. The schema checks what
 * makes them a correction (the reversal reverses the original, the copy corrects it, both are in the same state); the other fields
 * of an `EntryView` pass through unchecked, so the TypeScript type below is the full shape.
 */
export const sheetCorrectionResultViewSchema = z
  .object({
    original: sheetEntryRefSchema,
    reversal: z.looseObject({ id: z.uuid(), number: z.string().min(1), status: z.enum(['draft', 'pending_approval']), source: z.literal('reversal'), reversalOfId: z.uuid() }),
    corrected: z.looseObject({ id: z.uuid(), number: z.string().min(1), status: z.enum(['draft', 'pending_approval']), source: z.literal('manual'), correctsId: z.uuid() }),
  })
  .superRefine((view, ctx) => {
    if (view.reversal.reversalOfId !== view.original.id) ctx.addIssue({ code: 'custom', path: ['reversal', 'reversalOfId'], message: 'The reversal reverses the original' });
    if (view.corrected.correctsId !== view.original.id) ctx.addIssue({ code: 'custom', path: ['corrected', 'correctsId'], message: 'The corrected copy corrects the original' });
    if (view.reversal.id === view.corrected.id) ctx.addIssue({ code: 'custom', path: ['corrected', 'id'], message: 'The reversal and the corrected copy are two entries' });
    if (view.reversal.status !== view.corrected.status) ctx.addIssue({ code: 'custom', path: ['corrected', 'status'], message: 'Both drafts are submitted together or not at all' });
  });
export interface SheetCorrectionResultView {
  original: { id: string; number: string };
  reversal: EntryView;
  corrected: EntryView;
}

// ------------------------------------------------------------------------------------------------------------------ insights

/** The currency block every insight answer carries. PKR is the default; `rateDate` is null for PKR. */
const displayShape = { currency: currencySchema, rate: rate6, rateDate: daySchema.nullable() };

/** `?currency=` on its own (the KPI cards: always this month and today). */
export const insightKpisQuerySchema = z.object({ currency: queryField(currencySchema.default('PKR')) });
export type InsightKpisQuery = z.infer<typeof insightKpisQuerySchema>;

const insightRangeShape = {
  /** Missing: the last INSIGHT_DEFAULT_MONTHS months up to today. */
  from: queryField(daySchema.optional()),
  to: queryField(daySchema.optional()),
  /** The display currency; PKR unless USD is asked for. A USD request with no saved rate answers `400 rate_missing`. */
  currency: queryField(currencySchema.default('PKR')),
};
const insightTopShape = { top: queryField(z.coerce.number().int().min(1).max(INSIGHT_TOP_MAX).default(INSIGHT_TOP_DEFAULT)) };

/** `GET /insights/revenue-expense`, `/profit-trend`, `/cash` and `/ar-aging`. At most INSIGHT_MAX_RANGE_DAYS between `from` and `to`. */
export const insightRangeQuerySchema = withSheetRange(z.object(insightRangeShape), INSIGHT_MAX_RANGE_DAYS);
export type InsightRangeQuery = z.infer<typeof insightRangeQuerySchema>;

/** `GET /insights/expense-breakdown?top=6` (1 to 12 accounts, the rest in one "everything else" slice). */
export const insightExpenseBreakdownQuerySchema = withSheetRange(z.object({ ...insightRangeShape, ...insightTopShape }), INSIGHT_MAX_RANGE_DAYS);
export type InsightExpenseBreakdownQuery = z.infer<typeof insightExpenseBreakdownQuerySchema>;

/** `GET /insights/profit-by-project?by=project|client`. */
export const insightProfitByQuerySchema = withSheetRange(
  z.object({ ...insightRangeShape, by: queryField(z.enum(['project', 'client']).default('project')) }),
  INSIGHT_MAX_RANGE_DAYS,
);
export type InsightProfitByQuery = z.infer<typeof insightProfitByQuerySchema>;

const UUID_TEXT = z.uuid();
/** The `key` of a drill-down must fit its `kind` (design 5.5 #18). */
function drillKeyProblem(kind: InsightDrillKind, key: string): string | null {
  switch (kind) {
    case 'revenue-month':
    case 'expense-month':
    case 'profit-month':
    case 'cash-month':
      return monthSchema.safeParse(key).success ? null : 'The key of a month list is a month such as 2026-11';
    case 'expense-account':
      return key === 'other' || UUID_TEXT.safeParse(key).success ? null : 'The key of an expense list is an account id or "other"';
    case 'project':
    case 'client':
      return key === 'none' || UUID_TEXT.safeParse(key).success ? null : 'The key of this list is an id or "none"';
    case 'aging-bucket':
      return insightAgingBucketSchema.safeParse(key).success ? null : 'The key of an aging list is 0-30, 31-60, 61-90 or 90+';
  }
}

/**
 * `GET /insights/drill?kind&key&from&to&currency&top`: the lines behind a bar or a slice. `key` depends on `kind`: a month
 * (`2026-11`), an account id or `other`, a project or client id or `none`, or an aging bucket (`0-30`).
 */
export const insightDrillQuerySchema = withSheetRange(
  z.object({
    kind: insightDrillKindSchema,
    key: z.string().trim().min(1).max(60),
    ...insightRangeShape,
    ...insightTopShape,
  }),
  INSIGHT_MAX_RANGE_DAYS,
).superRefine((query, ctx) => {
  const problem = drillKeyProblem(query.kind, query.key);
  if (problem) ctx.addIssue({ code: 'custom', path: ['key'], message: problem });
});
export type InsightDrillQuery = z.infer<typeof insightDrillQuerySchema>;

/** A percent change with one decimal: 25 for "+25.0". `null` when there is nothing to compare with. */
const deltaSchema = z
  .number()
  .finite()
  .refine((v) => Math.abs(v * 10 - Math.round(v * 10)) < 1e-9, { message: 'A percent change has one decimal' })
  .nullable();

/** A figure as the graphs print it: two decimals, signed. */
const MONEY_FIGURE = /^-?\d{1,15}\.\d{2}$/;

/** PKR paisa to USD cents at a rate with six decimals (as an integer of millionths), rounded half away from zero: round2(pkr / rate). */
function usdCents(pkrPaisa: bigint, rateMicro: bigint): bigint {
  const negative = pkrPaisa < 0n;
  const numerator = (negative ? -pkrPaisa : pkrPaisa) * 1_000_000n;
  let cents = numerator / rateMicro;
  if ((numerator % rateMicro) * 2n >= rateMicro) cents += 1n;
  return negative ? -cents : cents;
}

/** The USD figure of a PKR figure at `rate` ("283.500000"), or null when the rate is not a usable rate. */
function usdFigure(pkr: string, rate: string): string | null {
  if (!/^\d{1,9}\.\d{6}$/.test(rate) || !MONEY_FIGURE.test(pkr)) return null;
  const micro = BigInt(rate.replace('.', ''));
  return micro > 0n ? fromPaisa(usdCents(toPaisa(pkr), micro)) : null;
}

/**
 * The first place where the USD figures are not the PKR figures converted, or null. Walks both bodies together: a money text must be
 * `round2(pkr / rate)` of its PKR twin (each figure is converted on its own, never added up in USD); everything else (months, keys,
 * labels, counts, changes, shares) must be the same in both.
 */
function conversionProblem(shown: unknown, pkr: unknown, rate: string, path: string): string | null {
  const at = (key: string | number) => (path ? `${path}.${key}` : String(key));
  if (typeof shown === 'string' && typeof pkr === 'string' && MONEY_FIGURE.test(shown) && MONEY_FIGURE.test(pkr)) {
    const expected = usdFigure(pkr, rate);
    return expected === shown ? null : `${path} is ${shown}, but the PKR figure ${pkr} at the rate ${rate} gives ${expected ?? 'nothing'}`;
  }
  if (Array.isArray(shown) && Array.isArray(pkr)) {
    if (shown.length !== pkr.length) return `${path} has ${shown.length} values and its PKR copy has ${pkr.length}`;
    for (let i = 0; i < shown.length; i++) {
      const problem = conversionProblem(shown[i], pkr[i], rate, at(i));
      if (problem) return problem;
    }
    return null;
  }
  if (isPlainObject(shown) && isPlainObject(pkr)) {
    const keys = Object.keys(shown);
    if (keys.length !== Object.keys(pkr).length) return `${path || 'the figures'} and the PKR copy have different fields`;
    for (const key of keys) {
      if (!(key in pkr)) return `${at(key)} is missing in the PKR copy`;
      const problem = conversionProblem(shown[key], pkr[key], rate, at(key));
      if (problem) return problem;
    }
    return null;
  }
  return Object.is(shown, pkr) ? null : `${path} must be the same in the PKR copy`;
}

type Issue = (path: (string | number)[], message: string) => void;

/**
 * An answer of the graphs that can be shown in USD. The body is the same in both currencies: `currency`, `rate` ("1.000000" for
 * PKR) and `rateDate` (null for PKR) sit beside it, and `pkr` is null for a PKR answer and holds the whole body again in exact PKR
 * for a USD one (RECONCILIATION A.19: a USD display always carries the PKR figures and the rate). Rules, on top of the body's own:
 *  - PKR: rate 1.000000, no rate day, `pkr` null.
 *  - USD: a rate above zero with its day, `pkr` present, and every money figure equal to `round2(pkr figure / rate)`.
 * `rules.both` runs on the body and on `pkr`; `rules.pkrExact` runs on the exact PKR body only (the PKR answer itself, or `pkr`),
 * where figures add up to the cent (converted USD figures can differ by cents from their total).
 */
function displayView<S extends z.ZodRawShape>(
  body: z.ZodObject<S>,
  rules: { both?: (body: z.infer<z.ZodObject<S>>, issue: Issue) => void; pkrExact?: (body: z.infer<z.ZodObject<S>>, issue: Issue) => void } = {},
) {
  type Body = z.infer<z.ZodObject<S>>;
  const envelope = ['currency', 'rate', 'rateDate', 'pkr'];
  return z.object({ ...displayShape, ...body.shape, pkr: body.nullable() }).superRefine((given, ctx) => {
    // The generic shape hides the envelope fields from the type checker, so they are read through this plain type.
    const view = given as unknown as { currency: 'PKR' | 'USD'; rate: string; rateDate: string | null; pkr: Body | null };
    const issue: Issue = (path, message) => ctx.addIssue({ code: 'custom', path, message });
    const main = Object.fromEntries(Object.entries(given).filter(([key]) => !envelope.includes(key))) as Body;
    const pkr = view.pkr;
    rules.both?.(main, issue);
    if (view.currency === 'PKR') {
      if (view.rate !== '1.000000') issue(['rate'], 'A PKR view has the rate 1.000000');
      if (view.rateDate !== null) issue(['rateDate'], 'A PKR view has no rate day');
      if (pkr !== null) issue(['pkr'], 'A PKR view has no separate PKR figures: pkr is null');
      rules.pkrExact?.(main, issue);
      return;
    }
    if (!(Number(view.rate) > 0)) issue(['rate'], 'A USD view has a rate above zero');
    if (view.rateDate === null) issue(['rateDate'], 'A USD view says on which day the rate was saved');
    if (pkr === null) {
      issue(['pkr'], 'A USD view carries the exact PKR figures in pkr');
      return;
    }
    const inPkr: Issue = (path, message) => issue(['pkr', ...path], message);
    rules.both?.(pkr, inPkr);
    rules.pkrExact?.(pkr, inPkr);
    const problem = conversionProblem(main, pkr, view.rate, '');
    if (problem) issue(['pkr'], problem);
  });
}

const monthsSchema = z.array(monthSchema).min(1).max(INSIGHT_MAX_MONTHS);
/** A series: one money text per month. */
const seriesSchema = z.array(signedAmount2);

/** The months of a series are listed once and every parallel array has one value per month. */
function seriesProblems(body: { months: string[] } & Record<string, unknown>, keys: string[], issue: Issue): void {
  if (!isUnique(body.months)) issue(['months'], 'A month is listed once');
  for (const key of keys) {
    const values = body[key];
    if (Array.isArray(values) && values.length !== body.months.length) issue([key], `${key} has one value per month`);
  }
}

/**
 * `GET /insights/kpis`: the five cards. This month so far (Pakistan time) against the same days last month; cash against last month's
 * end. The deltas are the percent change as a number with one decimal (`changePercent` with the KPI minimum base, as a number).
 */
export const insightKpisViewSchema = displayView(
  z.object({
    asOf: daySchema,
    cash: signedAmount2,
    cashDelta: deltaSchema,
    revenue: signedAmount2,
    revenueDelta: deltaSchema,
    expenses: signedAmount2,
    expensesDelta: deltaSchema,
    profit: signedAmount2,
    profitDelta: deltaSchema,
    unpaidInvoices: signedAmount2,
    unpaidCount: countSchema,
    /** Open invoices whose DUE date is before today. */
    overdueCount: countSchema,
  }),
  {
    both: (body, issue) => {
      if (body.overdueCount > body.unpaidCount) issue(['overdueCount'], 'Overdue invoices are a part of the unpaid ones');
    },
  },
);
export type InsightKpisView = z.infer<typeof insightKpisViewSchema>;

/** `GET /insights/revenue-expense`: parallel arrays, zero filled, one value per month. Also feeds the Home dashboard. */
export const insightRevenueExpenseViewSchema = displayView(
  z.object({ months: monthsSchema, revenue: seriesSchema, otherIncome: seriesSchema, expenses: seriesSchema, profit: seriesSchema }),
  { both: (body, issue) => seriesProblems(body, ['revenue', 'otherIncome', 'expenses', 'profit'], issue) },
);
export type InsightRevenueExpenseView = z.infer<typeof insightRevenueExpenseViewSchema>;

/** `GET /insights/profit-trend`: the profit array of the series above, on its own. */
export const insightProfitTrendViewSchema = displayView(z.object({ months: monthsSchema, profit: seriesSchema }), {
  both: (body, issue) => seriesProblems(body, ['profit'], issue),
});
export type InsightProfitTrendView = z.infer<typeof insightProfitTrendViewSchema>;

/** `GET /insights/cash`: cash and bank at each month end (the last month: at `to`). */
export const insightCashViewSchema = displayView(z.object({ months: monthsSchema, cash: seriesSchema }), {
  both: (body, issue) => seriesProblems(body, ['cash'], issue),
});
export type InsightCashView = z.infer<typeof insightCashViewSchema>;

/** One slice of the expense donut: an account, or `other` ("Everything else"). `share` is a percent of the slices, one decimal. */
export const insightExpenseSliceViewSchema = z.object({
  /** The account id, or `other`. */
  key: z.union([z.uuid(), z.literal('other')]),
  /** The account code; null for `other`. */
  code: z.string().min(1).max(10).nullable(),
  name: z.string().min(1),
  amount: signedAmount2,
  share: z.number().min(0).max(100),
});
export type InsightExpenseSliceView = z.infer<typeof insightExpenseSliceViewSchema>;

/**
 * `GET /insights/expense-breakdown`. Slices are the expense accounts with a positive net amount, largest first, the top N kept and
 * the rest in `other`; `notShown` is the net of the accounts that are zero or negative (normally 0.00). In exact PKR the slices
 * plus `notShown` add up to `total` (invariant I2).
 */
export const insightExpenseBreakdownViewSchema = displayView(
  z.object({
    total: signedAmount2,
    notShown: signedAmount2,
    slices: z.array(insightExpenseSliceViewSchema).max(INSIGHT_TOP_MAX + 1),
  }),
  {
    both: (body, issue) => {
      const others = body.slices.filter((s) => s.key === 'other');
      if (others.length > 1 || (others.length === 1 && body.slices[body.slices.length - 1]?.key !== 'other')) {
        issue(['slices'], 'There is at most one "other" slice and it comes last');
      }
    },
    pkrExact: (body, issue) => {
      if (sumMoney([...body.slices.map((s) => s.amount), body.notShown]) !== body.total) issue(['total'], 'The slices plus notShown add up to the total');
    },
  },
);
export type InsightExpenseBreakdownView = z.infer<typeof insightExpenseBreakdownViewSchema>;

/** One aging bucket: M9's four, by days since the issue date. */
export const insightAgingBucketViewSchema = z.object({ key: insightAgingBucketSchema, label: z.string().min(1), amount: signedAmount2, count: countSchema });
export type InsightAgingBucketView = z.infer<typeof insightAgingBucketViewSchema>;

/**
 * `GET /insights/ar-aging`: unpaid invoices by age. `asOf` is today until the aging "as at" fix reaches the graph, then
 * `min(to, today)`. `openCount` is the number of open invoices and `overdueCount` those whose DUE date is before `asOf`. The four
 * buckets, in order, add up to `total` and to `openCount` (exact PKR).
 */
export const insightArAgingViewSchema = displayView(
  z.object({
    asOf: daySchema,
    total: signedAmount2,
    openCount: countSchema,
    overdueCount: countSchema,
    buckets: z.array(insightAgingBucketViewSchema).length(INSIGHT_AGING_BUCKETS.length),
  }),
  {
    both: (body, issue) => {
      if (body.buckets.some((b, i) => b.key !== INSIGHT_AGING_BUCKETS[i])) issue(['buckets'], 'The buckets are 0-30, 31-60, 61-90 and 90+, in that order');
      if (body.overdueCount > body.openCount) issue(['overdueCount'], 'Overdue invoices are a part of the open ones');
    },
    pkrExact: (body, issue) => {
      if (sumMoney(body.buckets.map((b) => b.amount)) !== body.total) issue(['total'], 'The buckets add up to the total');
      if (body.buckets.reduce((n, b) => n + b.count, 0) !== body.openCount) issue(['openCount'], 'The buckets count every open invoice');
    },
  },
);
export type InsightArAgingView = z.infer<typeof insightArAgingViewSchema>;

const insightProfitFigures = { label: z.string().min(1), revenue: signedAmount2, costs: signedAmount2, profit: signedAmount2 };

/** One bar of the profit graph: a project or a client. `revenue` includes other income; `costs` are the expenses. */
export const insightProfitRowViewSchema = z.object({ key: z.uuid(), ...insightProfitFigures });
export type InsightProfitRowView = z.infer<typeof insightProfitRowViewSchema>;

/**
 * `GET /insights/profit-by-project`. Rows are sorted by profit, high to low. The lines without a project (or client) are not a bar:
 * they come back as `untagged` (key null). Rows plus `untagged` add up to the net profit of the range (invariant I1).
 */
export const insightProfitByViewSchema = displayView(
  z.object({
    by: z.enum(['project', 'client']),
    rows: z.array(insightProfitRowViewSchema),
    untagged: z.object({ key: z.null(), ...insightProfitFigures }),
  }),
  {
    pkrExact: (body, issue) => {
      for (let i = 1; i < body.rows.length; i++) {
        if (toPaisa(body.rows[i]!.profit) > toPaisa(body.rows[i - 1]!.profit)) {
          issue(['rows', i, 'profit'], 'Rows are sorted by profit, high to low');
          break;
        }
      }
    },
  },
);
export type InsightProfitByView = z.infer<typeof insightProfitByViewSchema>;

/** One ledger line behind a bar or a slice. `amount` is PKR (so the lines add up to the PKR total exactly); its sign is the kind's. */
export const insightDrillLineViewSchema = z.object({
  lineId: z.uuid(),
  entryId: z.uuid(),
  entryNumber: z.string().min(1).max(40),
  date: daySchema,
  accountCode: z.string().min(1).max(10),
  accountName: z.string(),
  description: z.string(),
  partyName: z.string().nullable(),
  amount: signedAmount2,
});
export type InsightDrillLineView = z.infer<typeof insightDrillLineViewSchema>;

/** One unpaid invoice of an aging bucket. `open` is the PKR amount still open. */
export const insightDrillInvoiceViewSchema = z.object({
  invoiceId: z.uuid(),
  number: z.string().min(1).max(40),
  partyName: z.string(),
  issueDate: daySchema,
  dueDate: daySchema,
  ageDays: z.number().int().min(0),
  open: signedAmount2,
  entryId: z.uuid().nullable(),
});
export type InsightDrillInvoiceView = z.infer<typeof insightDrillInvoiceViewSchema>;

const drillCommonShape = {
  title: z.string().min(1),
  ...displayShape,
  /** How many lines (or invoices) are behind the figure, not only the ones listed. */
  count: countSchema,
  /** The list was cut at INSIGHT_DRILL_MAX_LINES. */
  truncated: z.boolean(),
  /**
   * The exact total of everything behind the figure, in PKR and shown in the display currency (the same text for PKR); never the
   * sum of the page. The items below are always PKR, so they add up to `pkr` and the screen shows `display` with the rate.
   */
  total: z.object({ pkr: signedAmount2, display: signedAmount2 }),
};

/**
 * `GET /insights/drill`. Every kind but `aging-bucket` lists ledger lines of a range (`from` to `to`); the aging kind lists the
 * invoices of one age bucket as at a day (`asOf`). When the list is not cut, its amounts add up to `total.pkr` exactly (invariant
 * I5) and `count` is the number of items. In a USD view `total.display` is `round2(total.pkr / rate)`.
 */
export const insightDrillViewSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.enum(INSIGHT_LINE_DRILL_KINDS),
      key: z.string().min(1).max(60),
      from: daySchema,
      to: daySchema,
      ...drillCommonShape,
      items: z.array(insightDrillLineViewSchema).max(INSIGHT_DRILL_MAX_LINES),
    }),
    z.object({
      kind: z.literal('aging-bucket'),
      key: insightAgingBucketSchema,
      asOf: daySchema,
      ...drillCommonShape,
      items: z.array(insightDrillInvoiceViewSchema).max(INSIGHT_DRILL_MAX_LINES),
    }),
  ])
  .superRefine((view, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message });
    if (view.currency === 'PKR') {
      if (view.rate !== '1.000000') issue(['rate'], 'A PKR view has the rate 1.000000');
      if (view.rateDate !== null) issue(['rateDate'], 'A PKR view has no rate day');
      if (view.total.display !== view.total.pkr) issue(['total', 'display'], 'In a PKR view the display total is the PKR total');
    } else {
      if (!(Number(view.rate) > 0)) issue(['rate'], 'A USD view has a rate above zero');
      if (view.rateDate === null) issue(['rateDate'], 'A USD view says on which day the rate was saved');
      const expected = usdFigure(view.total.pkr, view.rate);
      if (expected !== null && expected !== view.total.display) issue(['total', 'display'], `The display total should be ${expected} (the PKR total at the rate)`);
    }
    const problem = drillKeyProblem(view.kind, view.key);
    if (problem) issue(['key'], problem);
    if ('from' in view && view.from > view.to) issue(['to'], 'The range ends before it starts');
    if (view.truncated) {
      if (view.count <= view.items.length) issue(['count'], 'A cut list has more lines behind it than it shows');
    } else {
      if (view.count !== view.items.length) issue(['count'], 'A list that is not cut shows every line');
      const amounts = view.items.map((item) => ('open' in item ? item.open : item.amount));
      if (sumMoney(amounts) !== view.total.pkr) issue(['total', 'pkr'], 'The lines add up to the PKR total');
    }
  });
export type InsightDrillView = z.infer<typeof insightDrillViewSchema>;
