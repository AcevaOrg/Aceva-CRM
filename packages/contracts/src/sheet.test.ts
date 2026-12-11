import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { z } from 'zod';
import { describe, expect, it } from 'vitest';
import * as everything from './index';
import * as sheet from './sheet';
import * as moneyMath from './money-math';
import {
  INSIGHT_AGING_BUCKETS,
  INSIGHT_DEFAULT_MONTHS,
  INSIGHT_DRILL_KINDS,
  INSIGHT_DRILL_MAX_LINES,
  INSIGHT_MAX_MONTHS,
  INSIGHT_MAX_RANGE_DAYS,
  INSIGHT_TOP_DEFAULT,
  INSIGHT_TOP_MAX,
  SHEET_AMOUNT_COLUMN_IDS,
  SHEET_COLUMN_IDS,
  SHEET_COLUMN_WIDTH_MAX,
  SHEET_COLUMN_WIDTH_MIN,
  SHEET_CORRECTION_MAX_EDITS,
  SHEET_DEFAULT_PAGE_SIZE,
  SHEET_DESCRIPTION_MAX,
  SHEET_EDIT_MODES,
  SHEET_FILTER_LIST_MAX,
  SHEET_IMPORT_ERROR_CODES,
  SHEET_IMPORT_FILE_FIELD,
  SHEET_IMPORT_MAX_BYTES,
  SHEET_IMPORT_MAX_ROWS,
  SHEET_MAX_PAGE_SIZE,
  SHEET_MAX_ROWS,
  SHEET_RANGE_PRESETS,
  SHEET_RANGE_PRESET_HELPER_KEYS,
  SHEET_ROW_SORTS,
  SHEET_SEARCH_MAX,
  SHEET_STATUSES,
  SHEET_VIEW_DEFINITION_MAX_BYTES,
  SHEET_VIEW_FILTER_MODEL_MAX_BYTES,
  SHEET_VIEW_FILTER_MODEL_MAX_DEPTH,
  SHEET_VIEW_MAX_PER_OWNER,
  SHEET_VIEW_MAX_SORT,
  SHEET_VIEW_NAME_MAX,
  SHEET_VIEW_NAME_MIN,
  insightArAgingViewSchema,
  insightCashViewSchema,
  insightDrillQuerySchema,
  insightDrillViewSchema,
  insightExpenseBreakdownQuerySchema,
  insightExpenseBreakdownViewSchema,
  insightKpisQuerySchema,
  insightKpisViewSchema,
  insightProfitByQuerySchema,
  insightProfitByViewSchema,
  insightProfitTrendViewSchema,
  insightRangeQuerySchema,
  insightRevenueExpenseViewSchema,
  sheetCorrectionResultViewSchema,
  sheetCorrectionSchema,
  sheetEntryParamsSchema,
  sheetExportQuerySchema,
  sheetImportCommitSchema,
  sheetImportCommitViewSchema,
  sheetImportFileSchema,
  sheetImportPreviewViewSchema,
  sheetImportRejectedBodySchema,
  sheetLineEditSchema,
  sheetLineParamsSchema,
  sheetRangeProblem,
  sheetRowViewSchema,
  sheetRowsPageViewSchema,
  sheetRowsQuerySchema,
  sheetSavedViewSchema,
  sheetViewCreateSchema,
  sheetViewDefinitionSchema,
  sheetViewParamsSchema,
  sheetViewShareSchema,
  sheetViewUpdateSchema,
  type EntryView,
} from './index';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const AT = '2026-11-19T09:30:00.000Z';

/** Parse and expect success; the message of a failure shows the issues. */
function accept<T extends z.ZodType>(schema: T, value: unknown, label = ''): z.infer<T> {
  const result = schema.safeParse(value);
  expect(result.success, `${label} ${result.success ? '' : JSON.stringify(result.error.issues)}`).toBe(true);
  return (result.success ? result.data : undefined) as z.infer<T>;
}

/** Parse and expect failure; returns the messages. When `fragment` is given, one message must contain it. */
function reject(schema: z.ZodType, value: unknown, fragment?: string, label = ''): string[] {
  const result = schema.safeParse(value);
  const shown = JSON.stringify(value, (_key, v) => (typeof v === 'bigint' ? `${v}n` : typeof v === 'symbol' ? String(v) : v)) ?? String(value);
  expect(result.success, `${label} should be refused: ${shown.slice(0, 200)}`).toBe(false);
  const messages = result.success ? [] : result.error.issues.map((i) => i.message);
  if (fragment) expect(messages.join(' | '), label).toContain(fragment);
  return messages;
}

// ----------------------------------------------------------------------------------------------------------------- constants

describe('constants and lists of Module 11', () => {
  it('the limits of the design', () => {
    expect(SHEET_MAX_ROWS).toBe(20_000);
    expect(SHEET_DEFAULT_PAGE_SIZE).toBe(1000);
    expect(SHEET_MAX_PAGE_SIZE).toBe(2000);
    expect(SHEET_IMPORT_MAX_ROWS).toBe(5000);
    expect(SHEET_IMPORT_MAX_BYTES).toBe(2 * 1024 * 1024);
    expect(SHEET_IMPORT_FILE_FIELD).toBe('file');
    expect(SHEET_VIEW_NAME_MIN).toBe(3);
    expect(SHEET_VIEW_NAME_MAX).toBe(80);
    expect(SHEET_VIEW_MAX_PER_OWNER).toBe(50);
    expect(SHEET_VIEW_DEFINITION_MAX_BYTES).toBe(16_384);
    expect(SHEET_VIEW_FILTER_MODEL_MAX_BYTES).toBe(8192);
    expect(SHEET_VIEW_FILTER_MODEL_MAX_DEPTH).toBe(4);
    expect(SHEET_VIEW_MAX_SORT).toBe(3);
    expect(SHEET_COLUMN_WIDTH_MIN).toBe(40);
    expect(SHEET_COLUMN_WIDTH_MAX).toBe(800);
    expect(SHEET_CORRECTION_MAX_EDITS).toBe(10);
    expect(SHEET_DESCRIPTION_MAX).toBe(300);
    expect(SHEET_SEARCH_MAX).toBe(100);
    expect(SHEET_FILTER_LIST_MAX).toBe(50);
    expect(INSIGHT_MAX_RANGE_DAYS).toBe(3660);
    expect(INSIGHT_DEFAULT_MONTHS).toBe(6);
    expect(INSIGHT_TOP_DEFAULT).toBe(6);
    expect(INSIGHT_TOP_MAX).toBe(12);
    expect(INSIGHT_DRILL_MAX_LINES).toBe(1000);
    expect(INSIGHT_MAX_MONTHS).toBe(122);
  });

  it('the status filter has the seven values of design 5.1, in_books first', () => {
    expect([...SHEET_STATUSES]).toEqual(['in_books', 'all', 'draft', 'pending_approval', 'posted', 'rejected', 'reversed']);
    expect([...SHEET_ROW_SORTS]).toEqual(['date_desc', 'date_asc']);
    expect([...SHEET_EDIT_MODES]).toEqual(['draft', 'correction', 'locked']);
  });

  it('the grid has the 14 columns of design 4.7 and four of them are amounts', () => {
    expect([...SHEET_COLUMN_IDS]).toEqual(['lock', 'date', 'entryNumber', 'account', 'description', 'client', 'project', 'employee', 'debit', 'credit', 'baseDebit', 'baseCredit', 'currency', 'status']);
    expect([...SHEET_AMOUNT_COLUMN_IDS]).toEqual(['debit', 'credit', 'baseDebit', 'baseCredit']);
    for (const column of SHEET_AMOUNT_COLUMN_IDS) expect(SHEET_COLUMN_IDS).toContain(column);
  });

  it('the five range presets map onto the five periods of the shared date helper, and their names are pinned', () => {
    expect([...SHEET_RANGE_PRESETS]).toEqual(['this_month', 'last_month', 'this_quarter', 'this_finance_year', 'last_12_months']);
    expect(Object.keys(SHEET_RANGE_PRESET_HELPER_KEYS)).toEqual([...SHEET_RANGE_PRESETS]);
    expect(Object.values(SHEET_RANGE_PRESET_HELPER_KEYS)).toEqual(['thisMonth', 'lastMonth', 'thisQuarter', 'financeYearToDate', 'last12Months']);
  });

  it('import errors: the design list, once each', () => {
    const design = [
      'no_file', 'empty', 'missing_columns', 'excel_not_supported', 'file_too_large', 'too_many_rows',
      'missing_ref', 'bad_date', 'bad_amount', 'both_sides', 'no_side', 'unknown_account', 'header_account', 'account_archived',
      'currency_mismatch', 'period_closed', 'period_closing', 'unknown_project', 'text_too_long',
      'unbalanced_entry', 'too_few_lines', 'mixed_header', 'duplicate_in_file', 'duplicate_of_existing',
    ];
    for (const code of design) expect(SHEET_IMPORT_ERROR_CODES, code).toContain(code);
    // what the import rules add for cases the design table leaves open
    for (const code of ['other_line_error', 'not_utf8', 'bad_quotes', 'duplicate_column', 'unknown_column', 'missing_account', 'wrong_column_count', 'too_many_lines', 'missing_description', 'total_too_large']) {
      expect(SHEET_IMPORT_ERROR_CODES, code).toContain(code);
    }
    expect(SHEET_IMPORT_ERROR_CODES).toHaveLength(design.length + 10);
    expect(new Set(SHEET_IMPORT_ERROR_CODES).size).toBe(SHEET_IMPORT_ERROR_CODES.length);
  });

  it('drill kinds and aging buckets', () => {
    expect([...INSIGHT_DRILL_KINDS]).toEqual(['revenue-month', 'expense-month', 'profit-month', 'cash-month', 'expense-account', 'project', 'client', 'aging-bucket']);
    expect([...INSIGHT_AGING_BUCKETS]).toEqual(['0-30', '31-60', '61-90', '90+']);
  });
});

// ----------------------------------------------------------------------------------------------------------------- range rule

describe('sheetRangeProblem', () => {
  it('finds a reversed range, a range that is too long, and nothing else', () => {
    expect(sheetRangeProblem({ from: '2026-11-20', to: '2026-11-19' })).toBe('range_reversed');
    expect(sheetRangeProblem({ from: '2026-11-19', to: '2026-11-19' })).toBeNull();
    expect(sheetRangeProblem({ from: '2026-01-01', to: '2026-12-31' })).toBeNull();
    // 2016-01-01 to 2026-01-01 is 3,653 days (ten years with the leap days of 2016, 2020 and 2024)
    expect(sheetRangeProblem({ from: '2016-01-01', to: '2026-01-01' }, 3660)).toBeNull();
    expect(sheetRangeProblem({ from: '2016-01-01', to: '2026-01-01' }, 3652)).toBe('range_too_long');
    expect(sheetRangeProblem({ from: '2016-01-01', to: '2025-12-31' }, 3652)).toBeNull();
    expect(sheetRangeProblem({ from: '2016-01-01', to: '2026-01-08' }, 3660)).toBeNull(); // exactly 3,660
    expect(sheetRangeProblem({ from: '2016-01-01', to: '2026-01-09' }, 3660)).toBe('range_too_long'); // 3,661
    expect(sheetRangeProblem({ from: '2016-01-01', to: '2026-01-09' })).toBeNull(); // no cap given
  });

  it('a missing end is never a problem', () => {
    expect(sheetRangeProblem({})).toBeNull();
    expect(sheetRangeProblem({ from: '2026-11-19' }, 1)).toBeNull();
    expect(sheetRangeProblem({ to: '2026-11-19' }, 1)).toBeNull();
  });
});

// ----------------------------------------------------------------------------------------------------------------- rows query

describe('GET /ledger/rows query (sheetRowsQuerySchema)', () => {
  it('a bare request gets the defaults of the design: in the books, page 1 of 1,000, newest first, no other filter', () => {
    expect(accept(sheetRowsQuerySchema, {})).toEqual({
      from: undefined,
      to: undefined,
      status: 'in_books',
      account: undefined,
      client: undefined,
      project: undefined,
      emp: undefined,
      group: undefined,
      currency: undefined,
      q: undefined,
      page: 1,
      pageSize: SHEET_DEFAULT_PAGE_SIZE,
      sort: 'date_desc',
    });
  });

  it('takes every filter of spec 9.11 under its spec name', () => {
    const query = accept(sheetRowsQuerySchema, {
      from: '2026-11-01',
      to: '2026-11-30',
      status: 'pending_approval',
      account: `${id(1)},${id(2)}`,
      client: id(3),
      project: id(4),
      emp: 'ACV-0010,ACV-0012',
      group: 'expense',
      currency: 'USD',
      q: 'internet',
      page: '3',
      pageSize: '2000',
      sort: 'date_asc',
    });
    expect(query).toMatchObject({
      from: '2026-11-01',
      to: '2026-11-30',
      status: 'pending_approval',
      account: [id(1), id(2)],
      client: [id(3)],
      project: [id(4)],
      emp: ['ACV-0010', 'ACV-0012'],
      group: 'expense',
      currency: 'USD',
      q: 'internet',
      page: 3,
      pageSize: 2000,
      sort: 'date_asc',
    });
  });

  it('every status of the design is accepted; the old M9 names are not parameters here', () => {
    for (const status of SHEET_STATUSES) expect(accept(sheetRowsQuerySchema, { status }).status).toBe(status);
    const stripped = accept(sheetRowsQuerySchema, { accountId: id(1), partyId: id(2), projectId: id(3), month: '2026-11' });
    expect(stripped).not.toHaveProperty('accountId');
    expect(stripped).not.toHaveProperty('partyId');
    expect(stripped).not.toHaveProperty('projectId');
    expect(stripped).not.toHaveProperty('month');
  });

  it('comma lists: spaces and empty parts are dropped, repeats removed, a repeated query name is one list', () => {
    expect(accept(sheetRowsQuerySchema, { account: ` ${id(1)} , ,${id(2)},${id(1)}` }).account).toEqual([id(1), id(2)]);
    expect(accept(sheetRowsQuerySchema, { account: [id(1), `${id(2)},${id(3)}`] }).account).toEqual([id(1), id(2), id(3)]);
    expect(accept(sheetRowsQuerySchema, { emp: [' ACV-0010', 'ACV-0011 '] }).emp).toEqual(['ACV-0010', 'ACV-0011']);
    expect(accept(sheetRowsQuerySchema, { account: ',,' }).account).toBeUndefined();
  });

  it('an empty or blank value is the same as leaving the parameter out', () => {
    const blank = accept(sheetRowsQuerySchema, { from: '', to: ' ', status: '', account: '', client: '', project: '', emp: '', group: '', currency: '', q: '   ', page: '', pageSize: '', sort: '' });
    expect(blank).toEqual(accept(sheetRowsQuerySchema, {}));
  });

  it('a range that is one day, or open at one end, is fine', () => {
    accept(sheetRowsQuerySchema, { from: '2026-11-19', to: '2026-11-19' });
    accept(sheetRowsQuerySchema, { from: '2026-11-19' });
    accept(sheetRowsQuerySchema, { to: '2026-11-19' });
    accept(sheetRowsQuerySchema, { from: '1990-01-01', to: '2099-12-31' }); // no length cap here: the 20,000-row cap does the job
  });

  it('refuses bad dates', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '2026-00-10', '19/11/2026', '2026-11-1', '2026-1-01', '20261119', 'today', '2026-11-19T00:00:00Z', 20261119]) {
      reject(sheetRowsQuerySchema, { from: bad }, undefined, `from=${String(bad)}`);
      reject(sheetRowsQuerySchema, { to: bad }, undefined, `to=${String(bad)}`);
    }
  });

  it('refuses a range that ends before it starts', () => {
    reject(sheetRowsQuerySchema, { from: '2026-11-20', to: '2026-11-19' }, 'The range ends before it starts');
    reject(sheetRowsQuerySchema, { from: '2027-01-01', to: '2026-12-31' }, 'The range ends before it starts');
  });

  it('refuses an unknown status, sort or group', () => {
    for (const status of ['posted,draft', 'IN_BOOKS', 'books', 'reversal', 'live', '0']) reject(sheetRowsQuerySchema, { status }, undefined, status);
    for (const sort of ['amount_desc', 'DATE_DESC', 'date', 'date_desc;drop', '-date', 'entry_desc']) reject(sheetRowsQuerySchema, { sort }, undefined, sort);
    for (const group of ['revenue', 'Asset', 'assets', 'all']) reject(sheetRowsQuerySchema, { group }, undefined, group);
  });

  it('the page size is capped at 2,000 and refused (not cut) above it', () => {
    accept(sheetRowsQuerySchema, { pageSize: '1' });
    expect(accept(sheetRowsQuerySchema, { pageSize: '2000' }).pageSize).toBe(2000);
    for (const pageSize of ['2001', '5000', '0', '-1', '1.5', 'abc', '1e9', '999999999999']) reject(sheetRowsQuerySchema, { pageSize }, undefined, pageSize);
  });

  it('page is a whole number from 1 to 20,000', () => {
    expect(accept(sheetRowsQuerySchema, { page: '20000' }).page).toBe(20_000);
    for (const page of ['0', '-1', '20001', '1.5', 'first', '999999999999']) reject(sheetRowsQuerySchema, { page }, undefined, page);
  });

  it('refuses a currency that is not PKR or USD', () => {
    for (const currency of ['EUR', 'usd', 'pkr', 'PKR,USD', 'Rs']) reject(sheetRowsQuerySchema, { currency }, undefined, currency);
    expect(accept(sheetRowsQuerySchema, { currency: 'PKR' }).currency).toBe('PKR');
  });

  it('refuses ids that are not ids and Emp-IDs that are not Emp-IDs, and lists above 50', () => {
    for (const account of ['1', 'abc', 'not-a-uuid', `${id(1)};drop`, `${id(1)},oops`, "' or 1=1 --"]) reject(sheetRowsQuerySchema, { account }, undefined, account);
    for (const emp of ['ACV-1', 'acv-0010', '10', 'ACV0010', 'ACV-0010,x', 'ACV-00x0']) reject(sheetRowsQuerySchema, { emp }, undefined, emp);
    const fifty = Array.from({ length: 50 }, (_, i) => id(i + 1)).join(',');
    expect(accept(sheetRowsQuerySchema, { account: fifty }).account).toHaveLength(50);
    reject(sheetRowsQuerySchema, { account: `${fifty},${id(99)}` }, undefined, '51 ids');
  });

  it('search text: up to 100 characters, trimmed; plain words, numbers, quotes and percent signs are fine', () => {
    expect(accept(sheetRowsQuerySchema, { q: '  Internet top-up  ' }).q).toBe('Internet top-up');
    expect(accept(sheetRowsQuerySchema, { q: 'x'.repeat(100) }).q).toHaveLength(100);
    for (const q of ["O'Brien & Sons", 'JE-2026-0042', 'R&D (Q3) 50% off', 'a_b', 'A/B test', "x'; drop table users; --", '\u062a\u0646\u062e\u0648\u0627\u06c1', 'caf\u00e9']) accept(sheetRowsQuerySchema, { q }, q);
    reject(sheetRowsQuerySchema, { q: 'x'.repeat(101) }, undefined, 'over-long q');
  });

  it('search text: refuses markup, paths, backslashes and control characters', () => {
    for (const q of [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      'a > b',
      '../../etc/passwd',
      '..\\..\\windows\\system32',
      'C:\\Users\\x',
      'a\\b',
      'x\u0000y',
      'two\nlines',
      'tab\there',
      'bell\u0007',
      '\u202eevil',
      'zero\u200bwidth',
      'del\u007f',
    ]) {
      reject(sheetRowsQuerySchema, { q }, undefined, JSON.stringify(q));
    }
  });

  it('unknown query parameters are dropped, not kept', () => {
    const query = accept(sheetRowsQuerySchema, { foo: 'bar', __proto__: 'x', order: 'asc' });
    expect(query).not.toHaveProperty('foo');
    expect(query).not.toHaveProperty('order');
  });

  it('exposes `.shape` (the routes build their request class from it and answer the range rule themselves)', () => {
    expect(Object.keys(sheetRowsQuerySchema.shape).sort()).toEqual(['account', 'client', 'currency', 'emp', 'from', 'group', 'page', 'pageSize', 'project', 'q', 'sort', 'status', 'to']);
  });
});

describe('GET /ledger/rows/export query (sheetExportQuerySchema)', () => {
  it('takes the same filters and no paging or sort', () => {
    const query = accept(sheetExportQuerySchema, { from: '2026-11-01', to: '2026-11-30', status: 'posted', account: id(1), emp: 'ACV-0010', q: 'office', page: '4', pageSize: '10', sort: 'date_asc' });
    expect(query).toMatchObject({ from: '2026-11-01', to: '2026-11-30', status: 'posted', account: [id(1)], emp: ['ACV-0010'], q: 'office' });
    expect(query).not.toHaveProperty('page');
    expect(query).not.toHaveProperty('pageSize');
    expect(query).not.toHaveProperty('sort');
  });

  it('a bare request exports the books (status in_books)', () => {
    expect(accept(sheetExportQuerySchema, {}).status).toBe('in_books');
  });

  it('refuses what the rows query refuses', () => {
    reject(sheetExportQuerySchema, { from: '2026-11-20', to: '2026-11-19' }, 'The range ends before it starts');
    reject(sheetExportQuerySchema, { from: '2026-02-30' });
    reject(sheetExportQuerySchema, { currency: 'EUR' });
    reject(sheetExportQuerySchema, { status: 'everything' });
    reject(sheetExportQuerySchema, { q: '<b>x</b>' });
    reject(sheetExportQuerySchema, { project: 'ACME-WEB' });
  });
});

// ----------------------------------------------------------------------------------------------------------------- saved views

const definition = (extra: Record<string, unknown> = {}) => ({
  version: 1,
  filters: { status: 'in_books', range: { preset: 'this_month' } },
  ...extra,
});

describe('saved view definition (sheetViewDefinitionSchema)', () => {
  it('the smallest definition is only a version: the books of the finance year to date, no sort, no column settings, no totals', () => {
    const defaults = { version: 1, filters: { status: 'in_books', range: { preset: 'this_finance_year' } }, sort: [], columns: {}, totals: {} };
    expect(accept(sheetViewDefinitionSchema, { version: 1 })).toEqual(defaults);
    expect(accept(sheetViewDefinitionSchema, { version: 1, filters: {} })).toEqual(defaults);
    expect(accept(sheetViewDefinitionSchema, { version: 1, filters: { status: 'draft' } }).filters).toEqual({ status: 'draft', range: { preset: 'this_finance_year' } });
    expect(accept(sheetViewDefinitionSchema, { version: 1, filters: { range: { preset: 'last_month' } } }).filters).toEqual({ status: 'in_books', range: { preset: 'last_month' } });
    expect(accept(sheetViewDefinitionSchema, definition())).toEqual({ ...defaults, filters: { status: 'in_books', range: { preset: 'this_month' } } });
  });

  it('a full definition is kept as it is', () => {
    const full = {
      version: 1,
      filters: {
        status: 'posted',
        range: { from: '2026-11-01', to: '2026-11-30' },
        account: [id(1)],
        group: 'expense',
        client: [id(2)],
        project: [id(3), id(4)],
        emp: ['ACV-0010'],
        currency: 'PKR',
        q: 'software',
      },
      filterModel: { account: { filterType: 'text', type: 'contains', filter: 'soft' }, debit: { filterType: 'number', type: 'greaterThan', filter: 1000 } },
      sort: [
        { colId: 'date', sort: 'desc' },
        { colId: 'project', sort: 'asc' },
      ],
      columns: { lock: { width: 48, pinned: 'left' }, date: { width: 110, pinned: 'left' }, description: { width: 320 }, status: { hidden: true }, baseCredit: { pinned: 'right' } },
      columnOrder: [...SHEET_COLUMN_IDS],
      totals: { debit: 'sum', credit: 'sum', baseDebit: 'avg', baseCredit: 'max', description: 'count', status: 'count' },
    };
    expect(accept(sheetViewDefinitionSchema, full)).toEqual(full);
  });

  it('each of the five presets and a fixed range is a period', () => {
    for (const preset of SHEET_RANGE_PRESETS) accept(sheetViewDefinitionSchema, definition({ filters: { status: 'all', range: { preset } } }));
    accept(sheetViewDefinitionSchema, definition({ filters: { status: 'all', range: { from: '2026-11-19', to: '2026-11-19' } } }));
  });

  it('refuses a period that is not one of these', () => {
    const withRange = (range: unknown) => definition({ filters: { status: 'all', range } });
    reject(sheetViewDefinitionSchema, withRange({ preset: 'finance_year_to_date' }), undefined, 'the helper name is not the stored name');
    reject(sheetViewDefinitionSchema, withRange({ preset: 'this_year' }));
    reject(sheetViewDefinitionSchema, withRange({ preset: 'THIS_MONTH' }));
    reject(sheetViewDefinitionSchema, withRange({ preset: 'next_month' }));
    reject(sheetViewDefinitionSchema, withRange({ preset: 'this_month', from: '2026-11-01', to: '2026-11-30' }), undefined, 'both forms');
    reject(sheetViewDefinitionSchema, withRange({ from: '2026-11-30', to: '2026-11-01' }), 'The range ends before it starts');
    reject(sheetViewDefinitionSchema, withRange({ from: '2026-11-01' }));
    reject(sheetViewDefinitionSchema, withRange({ from: '2026-02-30', to: '2026-03-01' }));
    reject(sheetViewDefinitionSchema, withRange({}));
    reject(sheetViewDefinitionSchema, withRange(null));
    reject(sheetViewDefinitionSchema, withRange('this_month'));
  });

  it('is strict: a key that is not in the design is refused, at every level', () => {
    reject(sheetViewDefinitionSchema, definition({ extra: 1 }));
    reject(sheetViewDefinitionSchema, definition({ ownerId: id(1) }));
    reject(sheetViewDefinitionSchema, { ...definition(), filters: { status: 'in_books', range: { preset: 'this_month' }, month: '2026-11' } });
    reject(sheetViewDefinitionSchema, definition({ sort: [{ colId: 'date', sort: 'asc', nulls: 'last' }] }));
    reject(sheetViewDefinitionSchema, definition({ columns: { date: { width: 100, color: 'red' } } }));
    reject(sheetViewDefinitionSchema, { filters: { status: 'in_books', range: { preset: 'this_month' } } }, undefined, 'version is required');
    reject(sheetViewDefinitionSchema, definition({ version: 2 }));
    reject(sheetViewDefinitionSchema, { ...definition(), version: '1' });
  });

  it('filters: ids, Emp-IDs, group, currency and search text are checked like the query', () => {
    const withFilters = (filters: Record<string, unknown>) => definition({ filters: { status: 'in_books', range: { preset: 'this_month' }, ...filters } });
    accept(sheetViewDefinitionSchema, withFilters({ account: [], client: [], project: [], emp: [] }));
    reject(sheetViewDefinitionSchema, withFilters({ account: ['x'] }));
    reject(sheetViewDefinitionSchema, withFilters({ emp: ['acv-1'] }));
    reject(sheetViewDefinitionSchema, withFilters({ group: 'income2' }));
    reject(sheetViewDefinitionSchema, withFilters({ currency: 'EUR' }));
    reject(sheetViewDefinitionSchema, withFilters({ status: 'books' }));
    reject(sheetViewDefinitionSchema, withFilters({ q: '<script>' }));
    reject(sheetViewDefinitionSchema, withFilters({ q: 'x'.repeat(101) }));
    reject(sheetViewDefinitionSchema, withFilters({ account: Array.from({ length: 51 }, (_, i) => id(i + 1)) }));
    reject(sheetViewDefinitionSchema, withFilters({ account: id(1) }), undefined, 'a view stores a list, not a text');
  });

  it('sort: at most 3, each column once, only columns of the grid', () => {
    accept(sheetViewDefinitionSchema, definition({ sort: [{ colId: 'date', sort: 'asc' }, { colId: 'account', sort: 'desc' }, { colId: 'debit', sort: 'asc' }] }));
    reject(sheetViewDefinitionSchema, definition({ sort: [{ colId: 'date', sort: 'asc' }, { colId: 'account', sort: 'asc' }, { colId: 'debit', sort: 'asc' }, { colId: 'credit', sort: 'asc' }] }), undefined, 'a 4th sort');
    reject(sheetViewDefinitionSchema, definition({ sort: [{ colId: 'date', sort: 'asc' }, { colId: 'date', sort: 'desc' }] }), 'A column can be sorted once');
    reject(sheetViewDefinitionSchema, definition({ sort: [{ colId: 'amount', sort: 'asc' }] }));
    reject(sheetViewDefinitionSchema, definition({ sort: [{ colId: 'date', sort: 'up' }] }));
    reject(sheetViewDefinitionSchema, definition({ sort: [{ colId: 'date', sort: null }] }));
  });

  it('columns: width 40 to 800, pinned left or right, hidden true or false, known columns only', () => {
    accept(sheetViewDefinitionSchema, definition({ columns: { date: { width: 40 }, account: { width: 800 }, status: { pinned: 'right', hidden: false } } }));
    for (const width of [39, 39.9, 20, 801, 800.1, 1000, '120', null, -50, Number.NaN]) reject(sheetViewDefinitionSchema, definition({ columns: { date: { width } } }), undefined, `width ${String(width)}`);
    expect(accept(sheetViewDefinitionSchema, definition({ columns: { date: { width: 99.5 } } })).columns.date?.width).toBe(99.5); // a grid can report a fraction
    for (const pinned of ['top', 'LEFT', true, null]) reject(sheetViewDefinitionSchema, definition({ columns: { date: { pinned } } }), undefined, `pinned ${String(pinned)}`);
    reject(sheetViewDefinitionSchema, definition({ columns: { date: { hidden: 'yes' } } }));
    reject(sheetViewDefinitionSchema, definition({ columns: { colour: { width: 100 } } }), undefined, 'unknown column');
    reject(sheetViewDefinitionSchema, definition({ columns: [] }));
    // a "__proto__" key is dropped, never kept: nothing is stored under it and the parsed object keeps its normal prototype
    const parsed = accept(sheetViewDefinitionSchema, definition({ columns: JSON.parse('{"__proto__": {"width": 100}, "date": {"width": 100}}') }));
    expect(Object.keys(parsed.columns)).toEqual(['date']);
    expect(Object.getPrototypeOf(parsed.columns)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).width).toBeUndefined();
  });

  it('columnOrder: known columns, each once', () => {
    accept(sheetViewDefinitionSchema, definition({ columnOrder: ['status', 'date'] }));
    reject(sheetViewDefinitionSchema, definition({ columnOrder: ['status', 'status'] }), 'A column can be listed once');
    reject(sheetViewDefinitionSchema, definition({ columnOrder: ['status', 'balance'] }));
    reject(sheetViewDefinitionSchema, definition({ columnOrder: [...SHEET_COLUMN_IDS, 'date'] }));
  });

  it('totals: all five functions on the four amount columns, only count on the others', () => {
    for (const column of SHEET_AMOUNT_COLUMN_IDS) {
      for (const fn of ['sum', 'avg', 'count', 'min', 'max']) accept(sheetViewDefinitionSchema, definition({ totals: { [column]: fn } }), `${column} ${fn}`);
    }
    for (const column of SHEET_COLUMN_IDS.filter((c) => !(SHEET_AMOUNT_COLUMN_IDS as readonly string[]).includes(c))) {
      accept(sheetViewDefinitionSchema, definition({ totals: { [column]: 'count' } }), `${column} count`);
      for (const fn of ['sum', 'avg', 'min', 'max']) reject(sheetViewDefinitionSchema, definition({ totals: { [column]: fn } }), 'amount columns', `${column} ${fn}`);
    }
    reject(sheetViewDefinitionSchema, definition({ totals: { debit: 'median' } }));
    reject(sheetViewDefinitionSchema, definition({ totals: { debit: 'SUM' } }));
    reject(sheetViewDefinitionSchema, definition({ totals: { balance: 'sum' } }));
    reject(sheetViewDefinitionSchema, definition({ totals: { description: 'sum' } }), undefined, 'a sum on the description');
  });

  describe('the grid column filters (filterModel)', () => {
    const withModel = (filterModel: unknown) => definition({ filterModel });

    it('takes the plain data of AG Grid, up to four levels deep (a combined filter is exactly four)', () => {
      accept(sheetViewDefinitionSchema, withModel({ account: { filterType: 'text', type: 'contains', filter: 'soft' } }));
      accept(sheetViewDefinitionSchema, withModel({ date: { filterType: 'date', type: 'inRange', dateFrom: '2026-11-01', dateTo: '2026-11-30' }, debit: { filterType: 'number', type: 'greaterThan', filter: 1000.5 } }));
      accept(
        sheetViewDefinitionSchema,
        withModel({
          account: {
            filterType: 'text',
            operator: 'AND',
            conditions: [
              { filterType: 'text', type: 'contains', filter: 'a' },
              { filterType: 'text', type: 'notContains', filter: null },
            ],
          },
        }),
      );
      accept(sheetViewDefinitionSchema, withModel({}));
      accept(sheetViewDefinitionSchema, withModel({ status: { values: ['posted', 'draft'], flag: true } }));
    });

    it('refuses a fifth level', () => {
      reject(sheetViewDefinitionSchema, withModel({ account: { conditions: [{ deeper: { x: 1 } }] } }), 'deeper than 4 levels');
      accept(sheetViewDefinitionSchema, withModel({ account: { a: { b: { c: 1 } } } })); // four levels of objects: still fine
      reject(sheetViewDefinitionSchema, withModel({ account: { a: { b: { c: { d: 1 } } } } }), 'deeper than 4 levels');
      reject(sheetViewDefinitionSchema, withModel({ account: [[[['x']]]] }), 'deeper than 4 levels');
    });

    it('refuses more than 8 KB', () => {
      const huge = Object.fromEntries(
        SHEET_COLUMN_IDS.map((column) => [
          column,
          {
            filterType: 'text',
            operator: 'AND',
            conditions: [
              { filterType: 'text', type: 'contains', filter: 'x'.repeat(480) },
              { filterType: 'text', type: 'contains', filter: 'y'.repeat(480) },
            ],
          },
        ]),
      );
      reject(sheetViewDefinitionSchema, withModel(huge), 'larger than 8192 bytes');
    });

    it('a model just under 8 KB is accepted', () => {
      const ok = Object.fromEntries(SHEET_COLUMN_IDS.map((column) => [column, { filterType: 'text', type: 'contains', filter: 'x'.repeat(480) }]));
      accept(sheetViewDefinitionSchema, withModel(ok));
    });

    it('refuses the keys that start a prototype attack, at the top and further down', () => {
      reject(sheetViewDefinitionSchema, withModel(JSON.parse('{"__proto__": {"polluted": true}}')), 'not allowed as a name');
      reject(sheetViewDefinitionSchema, withModel(JSON.parse('{"constructor": {"prototype": {}}}')), 'not allowed as a name');
      reject(sheetViewDefinitionSchema, withModel({ account: JSON.parse('{"__proto__": {"x": 1}}') }), 'not allowed as a name');
      reject(sheetViewDefinitionSchema, withModel({ account: { constructor: 1 } }), 'not allowed as a name');
      reject(sheetViewDefinitionSchema, withModel({ account: { prototype: 1 } }), 'not allowed as a name');
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    });

    it('refuses what is not plain JSON data', () => {
      reject(sheetViewDefinitionSchema, withModel([]), 'must be an object');
      reject(sheetViewDefinitionSchema, withModel(null), undefined, 'null');
      reject(sheetViewDefinitionSchema, withModel('x'), 'must be an object');
      reject(sheetViewDefinitionSchema, withModel(new Map()), 'must be an object');
      reject(sheetViewDefinitionSchema, withModel({ account: () => 1 }), 'Only plain data');
      reject(sheetViewDefinitionSchema, withModel({ account: { filter: undefined } }), 'Only plain data');
      reject(sheetViewDefinitionSchema, withModel({ account: { filter: 10n } }), 'Only plain data');
      reject(sheetViewDefinitionSchema, withModel({ account: { filter: Symbol('x') } }), 'Only plain data');
      reject(sheetViewDefinitionSchema, withModel({ account: { filter: new Date() } }), 'Only plain data');
      reject(sheetViewDefinitionSchema, withModel({ debit: { filter: Number.NaN } }), 'finite');
      reject(sheetViewDefinitionSchema, withModel({ debit: { filter: Number.POSITIVE_INFINITY } }), 'finite');
    });

    it('refuses control characters inside it (a NUL would make the database refuse the whole request)', () => {
      reject(sheetViewDefinitionSchema, withModel({ account: { filter: 'a\u0000b' } }), 'control character');
      reject(sheetViewDefinitionSchema, withModel({ account: { filter: 'a\nb' } }), 'control character');
      reject(sheetViewDefinitionSchema, withModel({ account: { 'x\u0000': 1 } }), 'not allowed as a name');
      reject(sheetViewDefinitionSchema, withModel({ account: { filter: ['ok', 'a\u0000b'] } }), 'control character');
    });

    it('the 8 KB total is the limit on texts and lists: longer single texts and longer lists are fine inside it', () => {
      accept(sheetViewDefinitionSchema, withModel({ account: { filter: 'x'.repeat(2000) } }));
      accept(sheetViewDefinitionSchema, withModel({ account: { filter: Array.from({ length: 200 }, () => 'x') } }));
      accept(sheetViewDefinitionSchema, withModel({ balance: { filter: 'x' } })); // the keys are whatever the grid calls its columns
      reject(sheetViewDefinitionSchema, withModel({ account: { filter: 'x'.repeat(9000) } }), 'larger than 8192 bytes');
    });
  });

  it('a definition that fills every list to its limit still fits in 16 KB', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => id(i + 1));
    const state = { width: 800, pinned: 'right', hidden: true };
    const full = {
      version: 1,
      filters: {
        status: 'pending_approval',
        range: { from: '2026-11-01', to: '2026-11-30' },
        account: many(50),
        group: 'expense',
        client: many(50),
        project: many(50),
        emp: Array.from({ length: 50 }, (_, i) => `ACV-${String(i + 1).padStart(4, '0')}`),
        currency: 'USD',
        q: 'x'.repeat(100),
      },
      filterModel: Object.fromEntries(SHEET_COLUMN_IDS.map((column) => [column, { filterType: 'text', type: 'contains', filter: 'x'.repeat(420) }])),
      sort: [{ colId: 'date', sort: 'asc' }, { colId: 'account', sort: 'asc' }, { colId: 'debit', sort: 'asc' }],
      columns: Object.fromEntries(SHEET_COLUMN_IDS.map((column) => [column, state])),
      columnOrder: [...SHEET_COLUMN_IDS],
      totals: Object.fromEntries(SHEET_COLUMN_IDS.map((column) => [column, 'count'])),
    };
    accept(sheetViewDefinitionSchema, full);
  });

  it('refuses a definition that would not fit the 16 KB database check (counted as jsonb prints it)', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => id(i + 1));
    const state = { width: 800, pinned: 'right', hidden: true };
    // 14 columns with two texts each: the longest text that the 8 KB rule of the filter model alone still lets through
    const modelOf = (len: number) =>
      Object.fromEntries(SHEET_COLUMN_IDS.map((column) => [column, { filterType: 'text', type: 'contains', filter: 'x'.repeat(len), filterTo: 'y'.repeat(len) }]));
    let longest = 0;
    while (longest < 500 && sheetViewDefinitionSchema.safeParse(definition({ filterModel: modelOf(longest + 1) })).success) longest++;
    expect(longest).toBeGreaterThan(200);
    expect(longest).toBeLessThan(300);

    const everythingFull = (filterModel: Record<string, unknown>) => ({
      version: 1,
      filters: {
        status: 'pending_approval',
        range: { from: '2026-11-01', to: '2026-11-30' },
        account: many(50),
        group: 'expense',
        client: many(50),
        project: many(50),
        emp: Array.from({ length: 50 }, (_, i) => `ACV-${String(i + 1).padStart(4, '0')}`),
        currency: 'USD',
        q: 'x'.repeat(100),
      },
      filterModel,
      sort: [{ colId: 'date', sort: 'asc' }, { colId: 'account', sort: 'asc' }, { colId: 'debit', sort: 'asc' }],
      columns: Object.fromEntries(SHEET_COLUMN_IDS.map((column) => [column, state])),
      columnOrder: [...SHEET_COLUMN_IDS],
      totals: Object.fromEntries(SHEET_COLUMN_IDS.map((column) => [column, 'count'])),
    });
    // every list full AND a filter model of 8,166 bytes: about 16.5 KB as jsonb prints it (a space after each colon and comma)
    const messages = reject(sheetViewDefinitionSchema, everythingFull(modelOf(longest)), undefined, 'over 16 KB');
    expect(messages.join(' | ')).toContain('A saved view is larger than 16384 bytes');
    // the same with a model of half the size is fine
    accept(sheetViewDefinitionSchema, everythingFull(modelOf(Math.floor(longest / 2))));
  });

  it('review fix F5: a number counts as many characters as the database prints for it (exact digits, no exponent)', () => {
    expect(sheet.sheetJsonbNumberText(1e300)).toBe(`1${'0'.repeat(300)}`);
    expect(sheet.sheetJsonbNumberText(-1e300)).toBe(`-1${'0'.repeat(300)}`);
    expect(sheet.sheetJsonbNumberText(1.5e300)).toBe(`15${'0'.repeat(299)}`);
    expect(sheet.sheetJsonbNumberText(1e21)).toBe(`1${'0'.repeat(21)}`);
    expect(sheet.sheetJsonbNumberText(1e-7)).toBe('0.0000001');
    expect(sheet.sheetJsonbNumberText(-1.5e-7)).toBe('-0.00000015');
    expect(sheet.sheetJsonbNumberText(1.2345e-10)).toBe('0.00000000012345');
    expect(sheet.sheetJsonbNumberText(1.5e21)).toBe(`15${'0'.repeat(20)}`);
    for (const n of [0, -0, 1, -5, 0.1, 12.5, 123456789, 999999999999999, 1e20, 1e-6, 123.456]) expect(sheet.sheetJsonbNumberText(n), String(n)).toBe(String(n === 0 ? 0 : n));
  });

  it('review fix F5: sixty values of 1e300 are refused as too large (the old count was 6 characters each, so the database check then gave a 500)', () => {
    const model = { filter: Array.from({ length: 60 }, () => 1e300) };
    reject(sheetViewDefinitionSchema, definition({ filterModel: model }), 'larger than', 'huge numbers');
    // a few of them still fit: 8 x 301 characters is under 8,192
    accept(sheetViewDefinitionSchema, definition({ filterModel: { filter: Array.from({ length: 8 }, () => 1e300) } }));
    // tiny numbers print long too
    reject(sheetViewDefinitionSchema, definition({ filterModel: { filter: Array.from({ length: 60 }, () => 1e-300) } }), 'larger than', 'tiny numbers');
  });
});

describe('saved view bodies and ids', () => {
  const body = (extra: Record<string, unknown> = {}) => ({ name: 'November expenses by project', definition: definition(), ...extra });

  it('create: a name and a definition; private unless shared is true', () => {
    expect(accept(sheetViewCreateSchema, body()).shared).toBe(false);
    expect(accept(sheetViewCreateSchema, body({ shared: true })).shared).toBe(true);
  });

  it('create: names of 3 to 80 characters, trimmed', () => {
    expect(accept(sheetViewCreateSchema, body({ name: '  USD lines  ' })).name).toBe('USD lines');
    accept(sheetViewCreateSchema, body({ name: 'abc' }));
    accept(sheetViewCreateSchema, body({ name: 'x'.repeat(80) }));
    reject(sheetViewCreateSchema, body({ name: 'ab' }), undefined, '2 characters');
    reject(sheetViewCreateSchema, body({ name: '  ab  ' }), undefined, '2 characters after trimming');
    reject(sheetViewCreateSchema, body({ name: 'x'.repeat(81) }), undefined, '81 characters');
    reject(sheetViewCreateSchema, body({ name: '' }));
    reject(sheetViewCreateSchema, body({ name: undefined }));
    reject(sheetViewCreateSchema, body({ name: 12345 }));
    reject(sheetViewCreateSchema, body({ name: ['a', 'b', 'c'] }));
  });

  it('create: names that are plain text are fine, markup and paths are not', () => {
    for (const name of ["Rana's clients", 'Revenue (USD) 2026', 'R&D spend: Q3', 'Q1/Q2 summary', 'Cash + bank', '\u0645\u0627\u06c1 \u0646\u0648\u0645\u0628\u0631']) accept(sheetViewCreateSchema, body({ name }), name);
    for (const name of ['<script>alert(1)</script>', '<b>bold</b>', '../../etc/passwd', '..\\..\\x', 'a\\b\\c', 'name\u0000', 'two\nlines', 'tab\tname', '\u202ereversed', 'a >= b', 'x..y']) {
      reject(sheetViewCreateSchema, body({ name }), undefined, JSON.stringify(name));
    }
  });

  it('create: shared must be a real boolean, the definition is required, other keys are dropped', () => {
    reject(sheetViewCreateSchema, body({ shared: 'true' }));
    reject(sheetViewCreateSchema, body({ shared: 1 }));
    reject(sheetViewCreateSchema, { name: 'November expenses' });
    reject(sheetViewCreateSchema, body({ definition: { version: 2 } }));
    accept(sheetViewCreateSchema, body({ definition: { version: 1 } })); // the smallest definition is only a version
    const parsed = accept(sheetViewCreateSchema, body({ ownerId: id(9), id: id(8), builtIn: true, mine: true }));
    expect(parsed).not.toHaveProperty('ownerId');
    expect(parsed).not.toHaveProperty('id');
    expect(parsed).not.toHaveProperty('builtIn');
  });

  it('update: rename, share, or replace the definition; an empty change is refused', () => {
    accept(sheetViewUpdateSchema, { name: 'New name' });
    accept(sheetViewUpdateSchema, { shared: false });
    accept(sheetViewUpdateSchema, { definition: definition() });
    accept(sheetViewUpdateSchema, { name: 'New name', shared: true, definition: definition() });
    reject(sheetViewUpdateSchema, {}, 'Change at least one');
    reject(sheetViewUpdateSchema, { foo: 1 }, 'Change at least one');
    reject(sheetViewUpdateSchema, { name: 'ab' });
    reject(sheetViewUpdateSchema, { name: '<script>' });
    reject(sheetViewUpdateSchema, { shared: 'yes' });
    reject(sheetViewUpdateSchema, { definition: { version: 2 } });
    expect(accept(sheetViewUpdateSchema, { shared: true, ownerId: id(2) })).not.toHaveProperty('ownerId');
  });

  it('share: one boolean', () => {
    expect(accept(sheetViewShareSchema, { shared: true })).toEqual({ shared: true });
    reject(sheetViewShareSchema, {});
    reject(sheetViewShareSchema, { shared: 'true' });
  });

  it('path: a database id, or a built-in id such as builtin:usd_lines', () => {
    accept(sheetViewParamsSchema, { id: id(1) });
    for (const good of ['builtin:usd_lines', 'builtin:all-lines', 'builtin:revenue_by_client']) accept(sheetViewParamsSchema, { id: good }, good);
    for (const bad of ['', '1', 'builtin:', 'builtin:USD', 'builtin:a b', 'builtin:../x', 'BUILTIN:usd', '../x', `${id(1)}/x`, id(1).slice(1), 'builtin:' + 'x'.repeat(41)]) reject(sheetViewParamsSchema, { id: bad }, undefined, bad);
  });
});

describe('saved view in a list (sheetSavedViewSchema)', () => {
  const mine = {
    id: id(1),
    name: 'November expenses by project',
    definition: definition(),
    shared: true,
    builtIn: false,
    mine: true,
    ownerEmpId: 'ACV-0010',
    updatedAt: AT,
  };
  const builtIn = { ...mine, id: 'builtin:usd_lines', name: 'USD lines', builtIn: true, mine: false, ownerEmpId: null, updatedAt: null, shared: true };

  it('a view of mine, a view of someone else, and a built-in one', () => {
    accept(sheetSavedViewSchema, mine);
    accept(sheetSavedViewSchema, { ...mine, mine: false, ownerEmpId: 'ACV-0012' });
    accept(sheetSavedViewSchema, builtIn);
  });

  it('keeps built-in and owned apart', () => {
    reject(sheetSavedViewSchema, { ...builtIn, mine: true }, 'belongs to nobody');
    reject(sheetSavedViewSchema, { ...builtIn, ownerEmpId: 'ACV-0010' }, 'belongs to nobody');
    reject(sheetSavedViewSchema, { ...mine, builtIn: true }, 'starts with builtin:');
    reject(sheetSavedViewSchema, { ...builtIn, builtIn: false }, 'starts with builtin:');
    reject(sheetSavedViewSchema, { ...mine, ownerEmpId: null }, 'has an owner');
    reject(sheetSavedViewSchema, { ...mine, updatedAt: '2026-11-19' });
    reject(sheetSavedViewSchema, { ...mine, definition: { version: 2 } });
  });
});

// ----------------------------------------------------------------------------------------------------------------- rows view

const row = (extra: Record<string, unknown> = {}) => ({
  id: id(1),
  entryId: id(2),
  entryNumber: 'JE-2026-0042',
  lineNo: 1,
  date: '2026-11-03',
  accountId: id(3),
  accountCode: '5300',
  accountName: 'Software',
  group: 'expense',
  description: 'Internet top-up',
  partyId: null,
  partyName: null,
  partyKind: null,
  projectId: null,
  projectCode: null,
  projectName: null,
  empId: null,
  employeeName: null,
  currency: 'PKR',
  exchangeRate: '1.000000',
  debit: '15000.00',
  credit: '0.00',
  baseDebit: '15000.00',
  baseCredit: '0.00',
  status: 'posted',
  source: 'manual',
  editMode: 'correction',
  lockedReason: null,
  correctsNumber: null,
  reversedByNumber: null,
  ...extra,
});

const usdRow = () =>
  row({
    id: id(11),
    entryId: id(12),
    entryNumber: 'JE-2026-0050',
    partyId: id(5),
    partyName: 'Acme Ltd',
    partyKind: 'client',
    projectId: id(6),
    projectCode: 'ACME-WEB',
    projectName: 'Acme website',
    empId: 'ACV-0010',
    employeeName: 'Finance Officer',
    currency: 'USD',
    exchangeRate: '281.000000',
    debit: '100.00',
    baseDebit: '28100.00',
    editMode: 'locked',
    lockedReason: 'Posted: read-only. The finance person makes corrections',
  });

const totals = {
  baseCurrency: 'PKR',
  lines: 2,
  debit: '43100.00',
  credit: '0.00',
  byCurrency: [
    { currency: 'PKR', debit: '15000.00', credit: '0.00' },
    { currency: 'USD', debit: '100.00', credit: '0.00' },
  ],
};

describe('a row of the sheet (sheetRowViewSchema)', () => {
  it('a PKR row, a USD row with its client, project and employee, a credit row', () => {
    accept(sheetRowViewSchema, row());
    accept(sheetRowViewSchema, usdRow());
    accept(sheetRowViewSchema, row({ debit: '0.00', credit: '15000.00', baseDebit: '0.00', baseCredit: '15000.00', accountCode: '1100', accountName: 'Bank', group: 'asset' }));
  });

  it('every status and source and edit mode that the design lists', () => {
    for (const status of ['draft', 'pending_approval', 'posted', 'rejected', 'reversed']) {
      accept(sheetRowViewSchema, row({ status, editMode: 'locked', lockedReason: 'Waiting for approval. The approver can reject it so it can be fixed' }), status);
    }
    for (const source of ['manual', 'invoice', 'bill', 'payment', 'transfer', 'payroll', 'payroll_payment', 'advance', 'reversal', 'revaluation', 'opening']) {
      accept(sheetRowViewSchema, row({ source, editMode: 'locked', lockedReason: `Made from ${source}. Correct it there` }), source);
    }
    accept(sheetRowViewSchema, row({ status: 'draft', editMode: 'draft' }));
    accept(sheetRowViewSchema, row({ status: 'posted', editMode: 'correction' }));
    accept(sheetRowViewSchema, row({ status: 'reversed', reversedByNumber: 'JE-2026-0071', editMode: 'locked', lockedReason: 'Reversed by JE-2026-0071' }));
    accept(sheetRowViewSchema, row({ correctsNumber: 'JE-2026-0042', status: 'draft', editMode: 'draft' }));
  });

  it('refuses a line that has two sides, or none', () => {
    reject(sheetRowViewSchema, row({ credit: '10.00', baseCredit: '10.00' }), 'a debit or a credit');
    reject(sheetRowViewSchema, row({ debit: '0.00', baseDebit: '0.00' }), 'a debit or a credit');
  });

  it('a PKR line has the rate 1 and the same amounts in PKR', () => {
    reject(sheetRowViewSchema, row({ exchangeRate: '281.000000' }), 'rate 1.000000');
    reject(sheetRowViewSchema, row({ baseDebit: '14999.00' }), 'same amount in PKR');
  });

  it('the edit mode fits the status and the reason', () => {
    reject(sheetRowViewSchema, row({ editMode: 'locked', lockedReason: null }), 'says why');
    reject(sheetRowViewSchema, row({ editMode: 'locked', lockedReason: '' }), 'says why');
    reject(sheetRowViewSchema, row({ editMode: 'correction', lockedReason: 'because' }), 'Only a locked row');
    reject(sheetRowViewSchema, row({ status: 'posted', editMode: 'draft' }), 'Only a draft');
    reject(sheetRowViewSchema, row({ source: 'invoice', editMode: 'correction' }), 'posted manual entry');
    reject(sheetRowViewSchema, row({ status: 'draft', editMode: 'correction' }), 'posted manual entry');
  });

  it('money is a string with exactly two decimals and no sign', () => {
    for (const bad of ['15000', '15000.5', '15,000.00', '-15000.00', 15000, null, '1e5', ' 15000.00', '15000.001']) {
      reject(sheetRowViewSchema, row({ debit: bad, baseDebit: bad }), undefined, `debit ${String(bad)}`);
    }
  });

  it('refuses unknown values for status, group, party kind, currency and a bad day or id', () => {
    reject(sheetRowViewSchema, row({ status: 'approved' }));
    reject(sheetRowViewSchema, row({ group: 'revenue' }));
    reject(sheetRowViewSchema, row({ partyKind: 'staff' }));
    reject(sheetRowViewSchema, row({ currency: 'EUR' }));
    reject(sheetRowViewSchema, row({ date: '2026-11-31' }));
    reject(sheetRowViewSchema, row({ id: '42' }));
    reject(sheetRowViewSchema, row({ empId: 'ACV-1' }));
    reject(sheetRowViewSchema, row({ editMode: 'edit' }));
    reject(sheetRowViewSchema, row({ lineNo: 0 }));
  });
});

describe('a page of rows (sheetRowsPageViewSchema)', () => {
  const page = (extra: Record<string, unknown> = {}) => ({ items: [row(), usdRow()], total: 2, page: 1, pageSize: 1000, totals, includesUnposted: false, ...extra });

  it('rows with the totals of the whole window in PKR and the figures per currency', () => {
    const parsed = accept(sheetRowsPageViewSchema, page());
    expect(parsed.totals.baseCurrency).toBe('PKR');
  });

  it('an empty window', () => {
    accept(sheetRowsPageViewSchema, page({ items: [], total: 0, totals: { baseCurrency: 'PKR', lines: 0, debit: '0.00', credit: '0.00', byCurrency: [] } }));
  });

  it('the totals are in PKR and are not for the page but the window', () => {
    accept(sheetRowsPageViewSchema, page({ items: [row()], total: 2 })); // page 1 of a bigger window
    reject(sheetRowsPageViewSchema, page({ totals: { ...totals, baseCurrency: 'USD' } }));
    reject(sheetRowsPageViewSchema, page({ totals: { ...totals, lines: 3 } }), 'number of rows in the window');
    reject(sheetRowsPageViewSchema, page({ totals: { ...totals, debit: '43100' } }));
    reject(sheetRowsPageViewSchema, page({ totals: { ...totals, byCurrency: [{ currency: 'EUR', debit: '1.00', credit: '0.00' }] } }));
  });

  it('never more than the 20,000-row cap and the 2,000-row page', () => {
    accept(sheetRowsPageViewSchema, page({ items: [], total: 20_000, totals: { ...totals, lines: 20_000 } }));
    reject(sheetRowsPageViewSchema, page({ items: [], total: 20_001, totals: { ...totals, lines: 20_001 } }));
    reject(sheetRowsPageViewSchema, page({ pageSize: 2001 }));
    reject(sheetRowsPageViewSchema, page({ pageSize: 1 }), 'at most pageSize rows');
    reject(sheetRowsPageViewSchema, page({ page: 0 }));
  });

  it('says whether unposted lines may be in the window', () => {
    accept(sheetRowsPageViewSchema, page({ includesUnposted: true }));
    reject(sheetRowsPageViewSchema, page({ includesUnposted: 'false' }));
    reject(sheetRowsPageViewSchema, { items: [], total: 0, page: 1, pageSize: 1000, totals });
  });
});

// ----------------------------------------------------------------------------------------------------------------- import

describe('import file and commit body', () => {
  it('a file is named without folder or markup and holds 1 byte to 2 MB', () => {
    accept(sheetImportFileSchema, { fileName: 'november-expenses.csv', size: 1234 });
    accept(sheetImportFileSchema, { fileName: 'Expenses (2) \u2013 Nov.csv', size: 1 });
    accept(sheetImportFileSchema, { fileName: 'x.csv', size: SHEET_IMPORT_MAX_BYTES });
    reject(sheetImportFileSchema, { fileName: 'x.csv', size: SHEET_IMPORT_MAX_BYTES + 1 }, 'larger than 2 MB');
    reject(sheetImportFileSchema, { fileName: 'x.csv', size: 0 }, 'empty');
    reject(sheetImportFileSchema, { fileName: 'x.csv', size: -5 });
    reject(sheetImportFileSchema, { fileName: 'x.csv', size: 10.5 });
    reject(sheetImportFileSchema, { fileName: 'x.csv', size: '100' });
  });

  it('refuses path-like, markup-like and control characters in the file name', () => {
    for (const fileName of ['../../etc/passwd', '..\\..\\x.csv', 'dir/x.csv', 'C:\\x.csv', 'a..b.csv', '<script>.csv', 'x*.csv', 'x?.csv', 'a|b.csv', 'x"y.csv', 'x\u0000.csv', 'x\ny.csv', '', '   ', 'x'.repeat(121)]) {
      reject(sheetImportFileSchema, { fileName, size: 10 }, undefined, JSON.stringify(fileName));
    }
  });

  it('commit: submit is "true" or "false", missing means false', () => {
    expect(accept(sheetImportCommitSchema, {}).submit).toBe(false);
    expect(accept(sheetImportCommitSchema, { submit: '' }).submit).toBe(false);
    expect(accept(sheetImportCommitSchema, { submit: 'true' }).submit).toBe(true);
    expect(accept(sheetImportCommitSchema, { submit: 'false' }).submit).toBe(false);
    expect(accept(sheetImportCommitSchema, { submit: true }).submit).toBe(true);
    expect(accept(sheetImportCommitSchema, { submit: false }).submit).toBe(false);
    for (const bad of ['yes', '1', 'TRUE', 'on', 1, [], {}]) reject(sheetImportCommitSchema, { submit: bad }, undefined, String(bad));
  });

  it('commit reads nothing but submit: rows sent by the browser are dropped', () => {
    const parsed = accept(sheetImportCommitSchema, { submit: 'true', rows: [{ ref: 'A1' }], entries: [], file: 'x' });
    expect(parsed).toEqual({ submit: true });
  });
});

/** Example B of the design, row for row (12 data rows, rows 2 to 13). */
function exampleB() {
  const ready = (rowNumber: number, ref: string, date: string, accountCode: string, accountName: string, description: string, debit: string, credit: string, project = '') => ({
    row: rowNumber, ref, date, accountCode, accountName: accountName as string | null, description, debit, credit, project, errors: [] as { code: string; message: string }[], ready: true,
  });
  const failed = (r: ReturnType<typeof ready>, code: string, message: string) => ({ ...r, errors: [{ code, message }], ready: false });
  const unbalanced = 'Entry A2: debits 42,000.00 do not equal credits 40,000.00';
  const closed = 'October 2026 is closed. Ask the Director to reopen it';
  const duplicate = 'Same as entry A1 in this file (rows 2 to 3)';
  const rows = [
    ready(2, 'A1', '2026-11-18', '5300', 'Software', 'Internet top-up', '15000.00', '0.00'),
    ready(3, 'A1', '2026-11-18', '1100', 'Bank', 'Internet top-up', '0.00', '15000.00'),
    failed(ready(4, 'A2', '2026-11-18', '5200', 'Office', 'Ads for the Harbor launch', '42000.00', '0.00', 'HARBOR'), 'unbalanced_entry', unbalanced),
    failed(ready(5, 'A2', '2026-11-18', '2100', 'Payables', 'Ads for the Harbor launch', '0.00', '40000.00', 'HARBOR'), 'unbalanced_entry', unbalanced),
    failed({ ...ready(6, 'A3', '2026-11-19', '5999', 'x', 'Team dinner', '8000.00', '0.00'), accountName: 'x' }, 'unknown_account', 'Unknown account 5999'),
    failed(ready(7, 'A3', '2026-11-19', '1100', 'Bank', 'Team dinner', '0.00', '8000.00'), 'other_line_error', 'Another line of this entry has an error'),
    failed(ready(8, 'A4', '2026-10-15', '5200', 'Office', 'Stationery', '3500.00', '0.00'), 'period_closed', closed),
    failed(ready(9, 'A4', '2026-10-15', '1100', 'Bank', 'Stationery', '0.00', '3500.00'), 'period_closed', closed),
    ready(10, 'A5', '2026-11-19', '5200', 'Office', 'Printer paper', '1250.00', '0.00'),
    ready(11, 'A5', '2026-11-19', '1100', 'Bank', 'Printer paper', '0.00', '1250.00'),
    failed(ready(12, 'A6', '2026-11-18', '5300', 'Software', 'Internet top-up', '15000.00', '0.00'), 'duplicate_in_file', duplicate),
    failed(ready(13, 'A6', '2026-11-18', '1100', 'Bank', 'Internet top-up', '0.00', '15000.00'), 'duplicate_in_file', duplicate),
  ];
  rows[4] = { ...rows[4]!, accountName: null };
  const entries = [
    { ref: 'A1', rows: [2, 3], total: '15000.00', ready: true },
    { ref: 'A2', rows: [4, 5], total: '42000.00', ready: false },
    { ref: 'A3', rows: [6, 7], total: '8000.00', ready: false },
    { ref: 'A4', rows: [8, 9], total: '3500.00', ready: false },
    { ref: 'A5', rows: [10, 11], total: '1250.00', ready: true },
    { ref: 'A6', rows: [12, 13], total: '15000.00', ready: false },
  ];
  return {
    fileName: 'november-import.csv',
    sha256: 'a'.repeat(64),
    rowCount: 12,
    entryCount: 6,
    goodEntryCount: 2,
    goodRowCount: 4,
    errorRowCount: 8,
    rows,
    entries,
  };
}

describe('import preview (sheetImportPreviewViewSchema)', () => {
  it('design example B: 12 rows, 4 good rows in 2 entries, 8 rows need fixing', () => {
    const preview = accept(sheetImportPreviewViewSchema, exampleB());
    expect(`${preview.rowCount} rows, ${preview.goodRowCount} good rows in ${preview.goodEntryCount} entries, ${preview.errorRowCount} rows need fixing`).toBe('12 rows, 4 good rows in 2 entries, 8 rows need fixing');
    expect(preview.rows[4]!.accountName).toBeNull(); // the unknown account has no name
  });

  it('a file with nothing in it but good rows', () => {
    const view = exampleB();
    accept(sheetImportPreviewViewSchema, { ...view, rowCount: 4, entryCount: 2, goodEntryCount: 2, goodRowCount: 4, errorRowCount: 0, rows: [view.rows[0], view.rows[1], view.rows[8], view.rows[9]], entries: [view.entries[0], view.entries[4]] });
    accept(sheetImportPreviewViewSchema, { ...view, rowCount: 0, entryCount: 0, goodEntryCount: 0, goodRowCount: 0, errorRowCount: 0, rows: [], entries: [] });
  });

  it('the counts have to be true', () => {
    const view = exampleB();
    reject(sheetImportPreviewViewSchema, { ...view, rowCount: 13 }, 'number of rows');
    reject(sheetImportPreviewViewSchema, { ...view, entryCount: 5 }, 'number of entries');
    reject(sheetImportPreviewViewSchema, { ...view, goodRowCount: 5 }, 'ready rows');
    reject(sheetImportPreviewViewSchema, { ...view, errorRowCount: 7 }, 'not ready');
    reject(sheetImportPreviewViewSchema, { ...view, goodEntryCount: 3 }, 'ready entries');
  });

  it('a row is ready exactly when it has no errors, and an entry is excluded as a whole', () => {
    const view = exampleB();
    reject(sheetImportPreviewViewSchema, { ...view, rows: view.rows.map((r, i) => (i === 0 ? { ...r, errors: [{ code: 'bad_date', message: 'x' }] } : r)) }, 'exactly when it has no errors');
    reject(sheetImportPreviewViewSchema, { ...view, rows: view.rows.map((r, i) => (i === 2 ? { ...r, errors: [], ready: true } : r)), goodRowCount: 5, errorRowCount: 7 }, 'as ready as its entry');
    reject(sheetImportPreviewViewSchema, { ...view, entries: view.entries.map((e) => (e.ref === 'A1' ? { ...e, rows: [2, 3, 99] } : e)) }, 'Row 99');
  });

  it('row numbers start at 2 (the header is row 1) and error codes are the known ones', () => {
    const view = exampleB();
    reject(sheetImportPreviewViewSchema, { ...view, rows: view.rows.map((r, i) => (i === 0 ? { ...r, row: 1 } : r)) });
    reject(sheetImportPreviewViewSchema, { ...view, rows: view.rows.map((r, i) => (i === 2 ? { ...r, errors: [{ code: 'weird', message: 'x' }] } : r)) });
    reject(sheetImportPreviewViewSchema, { ...view, rows: view.rows.map((r, i) => (i === 2 ? { ...r, errors: [{ code: 'bad_date' }] } : r)) });
  });

  it('refuses a bad hash, a missing file name and money with one decimal', () => {
    const view = exampleB();
    reject(sheetImportPreviewViewSchema, { ...view, sha256: 'A'.repeat(64) });
    reject(sheetImportPreviewViewSchema, { ...view, sha256: 'a'.repeat(63) });
    reject(sheetImportPreviewViewSchema, { ...view, fileName: '' });
    reject(sheetImportPreviewViewSchema, { ...view, entries: view.entries.map((e, i) => (i === 0 ? { ...e, total: '15000.5' } : e)) });
  });

  it('shows what was typed: empty cells, text that is not an amount, very long text, and an entry whose total cannot be read', () => {
    const view = exampleB();
    const odd = {
      ...view,
      rows: view.rows.map((r, i) => (i === 2 ? { ...r, debit: 'forty-two', credit: '', description: 'x'.repeat(5000), ref: 'R'.repeat(300) } : r)),
      entries: view.entries.map((e) => (e.ref === 'A2' ? { ...e, total: '' } : e)),
    };
    accept(sheetImportPreviewViewSchema, odd);
  });

  it('every error code the import rules can give is a known one', () => {
    const view = exampleB();
    for (const code of SHEET_IMPORT_ERROR_CODES) {
      const rows = view.rows.map((r, i) => (i === 2 ? { ...r, errors: [{ code, message: `error ${code}` }] } : r));
      accept(sheetImportPreviewViewSchema, { ...view, rows }, code);
    }
  });

  it('no more than 5,000 rows', () => {
    const view = exampleB();
    const many = Array.from({ length: SHEET_IMPORT_MAX_ROWS + 1 }, (_, i) => ({ ...view.rows[0]!, row: i + 2 }));
    reject(sheetImportPreviewViewSchema, { ...view, rowCount: many.length, goodRowCount: many.length, errorRowCount: 0, entryCount: 0, goodEntryCount: 0, rows: many, entries: [] });
    const exactly = many.slice(0, SHEET_IMPORT_MAX_ROWS);
    accept(sheetImportPreviewViewSchema, { ...view, rowCount: exactly.length, goodRowCount: exactly.length, errorRowCount: 0, entryCount: 0, goodEntryCount: 0, rows: exactly, entries: [] });
  });
});

describe('import commit answer and rejected file', () => {
  const commit = {
    batchId: id(30),
    created: [
      { ref: 'A1', id: id(31), number: 'JE-2026-0073' },
      { ref: 'A5', id: id(32), number: 'JE-2026-0074' },
    ],
    skipped: [
      { ref: 'A2', errors: [{ code: 'unbalanced_entry', message: 'Entry A2: debits 42,000.00 do not equal credits 40,000.00' }] },
      { ref: 'A3', errors: [{ code: 'unknown_account', message: 'Unknown account 5999' }] },
      { ref: 'A4', errors: [{ code: 'period_closed', message: 'October 2026 is closed. Ask the Director to reopen it' }] },
      { ref: 'A6', errors: [{ code: 'duplicate_in_file', message: 'Same as entry A1 in this file (rows 2 to 3)' }] },
    ],
    submitted: false,
  };

  it('design example B: two drafts created, four entries skipped', () => {
    const parsed = accept(sheetImportCommitViewSchema, commit);
    expect(parsed.created.map((c) => c.number)).toEqual(['JE-2026-0073', 'JE-2026-0074']);
    expect(parsed.skipped).toHaveLength(4);
    accept(sheetImportCommitViewSchema, { ...commit, submitted: true });
    accept(sheetImportCommitViewSchema, { ...commit, created: [], skipped: [] });
  });

  it('an entry is saved or skipped, once', () => {
    reject(sheetImportCommitViewSchema, { ...commit, created: [commit.created[0], commit.created[0]] }, 'saved once');
    reject(sheetImportCommitViewSchema, { ...commit, skipped: [{ ...commit.skipped[0]!, ref: 'A1' }] }, 'not both');
    reject(sheetImportCommitViewSchema, { ...commit, skipped: [{ ref: 'A2', errors: [] }] });
    reject(sheetImportCommitViewSchema, { ...commit, batchId: 'batch-1' });
    reject(sheetImportCommitViewSchema, { ...commit, created: [{ ref: 'A1', id: 'x', number: 'JE-1' }] });
    reject(sheetImportCommitViewSchema, { ...commit, submitted: 'no' });
  });

  it('a file that cannot be read answers 400 (or 413) with the error list', () => {
    accept(sheetImportRejectedBodySchema, { statusCode: 400, code: 'excel_not_supported', message: 'This looks like an Excel file. Save it as CSV (UTF-8) first', errors: [{ code: 'excel_not_supported', message: 'This looks like an Excel file. Save it as CSV (UTF-8) first' }] });
    accept(sheetImportRejectedBodySchema, { statusCode: 413, code: 'file_too_large', message: 'The file is larger than 2 MB', errors: [{ code: 'file_too_large', message: 'The file is larger than 2 MB' }] });
    accept(sheetImportRejectedBodySchema, { statusCode: 400, code: 'missing_columns', message: 'Missing columns', errors: [{ code: 'missing_columns', message: 'The file has no "account" column' }, { code: 'missing_columns', message: 'The file has no "date" column' }] });
    reject(sheetImportRejectedBodySchema, { statusCode: 404, code: 'no_file', message: 'x', errors: [{ code: 'no_file', message: 'x' }] });
    reject(sheetImportRejectedBodySchema, { statusCode: 400, code: 'no_file', message: 'x', errors: [] });
    reject(sheetImportRejectedBodySchema, { statusCode: 400, code: 'oops', message: 'x', errors: [{ code: 'no_file', message: 'x' }] });
  });
});

// ----------------------------------------------------------------------------------------------------------------- edits

describe('draft line edit (sheetLineEditSchema)', () => {
  it('a description, a debit or a credit', () => {
    expect(accept(sheetLineEditSchema, { description: '  Internet top-up  ' })).toEqual({ description: 'Internet top-up' });
    expect(accept(sheetLineEditSchema, { debit: '12500.00' })).toEqual({ debit: '12500.00' });
    expect(accept(sheetLineEditSchema, { credit: '0.01' })).toEqual({ credit: '0.01' });
    expect(accept(sheetLineEditSchema, { debit: '12500.5' })).toEqual({ debit: '12500.5' });
    expect(accept(sheetLineEditSchema, { description: '' })).toEqual({ description: '' }); // clears the text
    expect(accept(sheetLineEditSchema, { description: null })).toEqual({ description: null }); // so does null
    expect(accept(sheetLineEditSchema, { description: 'x'.repeat(SHEET_DESCRIPTION_MAX) }).description).toHaveLength(300);
  });

  it('needs a change, and never a debit and a credit together', () => {
    reject(sheetLineEditSchema, {}, 'Change the description');
    reject(sheetLineEditSchema, { note: 'x' }, 'Change the description');
    reject(sheetLineEditSchema, { debit: '10.00', credit: '10.00' }, 'change one of them');
    accept(sheetLineEditSchema, { description: 'x', debit: '10.00' });
  });

  it('refuses amounts that are not a positive amount with at most two decimals', () => {
    for (const bad of ['0', '0.00', '-1.00', '1.234', '1,250.00', '1e3', 'abc', '', ' ', '+5', '.5', '5.', 1250, null, '1234567890123']) {
      reject(sheetLineEditSchema, { debit: bad }, undefined, `debit ${JSON.stringify(bad)}`);
      reject(sheetLineEditSchema, { credit: bad }, undefined, `credit ${JSON.stringify(bad)}`);
    }
  });

  it('refuses a description over 300 characters or with control characters', () => {
    reject(sheetLineEditSchema, { description: 'x'.repeat(301) });
    reject(sheetLineEditSchema, { description: 'a\u0000b' }, 'control characters');
    reject(sheetLineEditSchema, { description: 'a\nb' }, 'control characters');
    reject(sheetLineEditSchema, { description: 5 });
    accept(sheetLineEditSchema, { description: "R&D <Acme> 50% 'quoted'" }); // markup is shown as text, so it is only control characters that are refused
  });

  it('the two ids of the path', () => {
    accept(sheetLineParamsSchema, { id: id(1), lineId: id(2) });
    reject(sheetLineParamsSchema, { id: id(1), lineId: 'line-1' });
    reject(sheetLineParamsSchema, { id: '../1', lineId: id(2) });
    accept(sheetEntryParamsSchema, { id: id(1) });
    reject(sheetEntryParamsSchema, { id: 'JE-2026-0042' });
  });
});

describe('correction request (sheetCorrectionSchema)', () => {
  const edit = (extra: Record<string, unknown> = {}) => ({ lineId: id(1), debit: '12500.00', ...extra });

  it('design example C: one edit, nothing else', () => {
    expect(accept(sheetCorrectionSchema, { edits: [edit()] })).toEqual({ edits: [{ lineId: id(1), debit: '12500.00' }], submit: false });
  });

  it('with a reason, a day and the submit switch', () => {
    const parsed = accept(sheetCorrectionSchema, { reason: 'Wrong amount typed in November', date: '2026-11-19', submit: true, edits: [edit(), { lineId: id(2), description: 'Internet top-up (corrected)' }] });
    expect(parsed).toMatchObject({ reason: 'Wrong amount typed in November', date: '2026-11-19', submit: true });
    expect(parsed.edits).toHaveLength(2);
  });

  it('from 1 to 10 edits, each on its own line', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ lineId: id(i + 1), description: `line ${i + 1}` }));
    accept(sheetCorrectionSchema, { edits: many(SHEET_CORRECTION_MAX_EDITS) });
    reject(sheetCorrectionSchema, { edits: many(SHEET_CORRECTION_MAX_EDITS + 1) });
    reject(sheetCorrectionSchema, { edits: [] });
    reject(sheetCorrectionSchema, {});
    reject(sheetCorrectionSchema, { edits: [edit(), edit({ debit: undefined, description: 'again' })] }, 'edited once');
    reject(sheetCorrectionSchema, { edits: 'all' });
  });

  it('each edit needs a line id and one change, on one side', () => {
    reject(sheetCorrectionSchema, { edits: [{ debit: '10.00' }] });
    reject(sheetCorrectionSchema, { edits: [{ lineId: 'x', debit: '10.00' }] });
    reject(sheetCorrectionSchema, { edits: [{ lineId: id(1) }] }, 'Change the description');
    reject(sheetCorrectionSchema, { edits: [{ lineId: id(1), debit: '10.00', credit: '10.00' }] }, 'change one of them');
    reject(sheetCorrectionSchema, { edits: [{ lineId: id(1), debit: '-10.00' }] });
    reject(sheetCorrectionSchema, { edits: [{ lineId: id(1), debit: '0.00' }] });
    reject(sheetCorrectionSchema, { edits: [{ lineId: id(1), credit: '1.234' }] });
  });

  it('the reason is 5 to 500 characters of text, the day is a real day, submit is a boolean', () => {
    accept(sheetCorrectionSchema, { reason: null, edits: [edit()] }); // null = the server makes one up, like leaving it out
    accept(sheetCorrectionSchema, { reason: 'abcde', edits: [edit()] });
    accept(sheetCorrectionSchema, { reason: 'x'.repeat(500), edits: [edit()] });
    reject(sheetCorrectionSchema, { reason: 'abcd', edits: [edit()] }, 'at least 5');
    reject(sheetCorrectionSchema, { reason: '  abcd  ', edits: [edit()] });
    reject(sheetCorrectionSchema, { reason: 'x'.repeat(501), edits: [edit()] });
    reject(sheetCorrectionSchema, { reason: 'bad\u0000reason', edits: [edit()] }, 'control characters');
    reject(sheetCorrectionSchema, { date: '2026-02-30', edits: [edit()] });
    reject(sheetCorrectionSchema, { date: '19-11-2026', edits: [edit()] });
    reject(sheetCorrectionSchema, { submit: 'true', edits: [edit()] });
  });
});

describe('correction answer (sheetCorrectionResultViewSchema)', () => {
  const entry = (extra: Partial<EntryView> & { id: string; number: string }): EntryView => ({
    date: '2026-11-19',
    description: 'x',
    source: 'manual',
    sourceRef: null,
    purpose: null,
    projectId: null,
    projectCode: null,
    currency: 'PKR',
    exchangeRate: '1.000000',
    total: '12500.00',
    totalBase: '12500.00',
    status: 'draft',
    requiredLevel: 2,
    requiredApproverLabel: 'Director',
    needsStepUp: false,
    canApprove: false,
    makerEmpId: 'ACV-0010',
    makerName: 'Finance Officer',
    createdAt: AT,
    submittedAt: null,
    approvedByEmpId: null,
    postedAt: null,
    rejectedByEmpId: null,
    rejectedReason: null,
    reversalOfId: null,
    reversalOfNumber: null,
    reversedById: null,
    reversedByNumber: null,
    correctsId: null,
    correctsNumber: null,
    correctedById: null,
    correctedByNumber: null,
    approvalWaitsForNumber: null,
    lines: [],
    events: [],
    receipts: [],
    ...extra,
  });
  const result = (extra: Record<string, unknown> = {}) => ({
    original: { id: id(40), number: 'JE-2026-0042' },
    reversal: entry({ id: id(41), number: 'JE-2026-0071', source: 'reversal', reversalOfId: id(40), reversalOfNumber: 'JE-2026-0042' }),
    corrected: entry({ id: id(42), number: 'JE-2026-0072', source: 'manual', correctsId: id(40), correctsNumber: 'JE-2026-0042', approvalWaitsForNumber: 'JE-2026-0071' }),
    ...extra,
  });

  it('design example C: the reversal JE-2026-0071 and the corrected copy JE-2026-0072', () => {
    const parsed = accept(sheetCorrectionResultViewSchema, result());
    expect(parsed.reversal.number).toBe('JE-2026-0071');
    expect(parsed.corrected.number).toBe('JE-2026-0072');
    expect(parsed.reversal).toHaveProperty('makerEmpId', 'ACV-0010'); // the rest of the EntryView passes through
  });

  it('both submitted', () => {
    accept(sheetCorrectionResultViewSchema, {
      ...result(),
      reversal: entry({ id: id(41), number: 'JE-2026-0071', source: 'reversal', reversalOfId: id(40), status: 'pending_approval' }),
      corrected: entry({ id: id(42), number: 'JE-2026-0072', correctsId: id(40), status: 'pending_approval' }),
    });
  });

  it('what makes it a correction is checked', () => {
    reject(sheetCorrectionResultViewSchema, result({ reversal: entry({ id: id(41), number: 'JE-1', source: 'reversal', reversalOfId: id(99) }) }), 'reverses the original');
    reject(sheetCorrectionResultViewSchema, result({ corrected: entry({ id: id(42), number: 'JE-2', correctsId: id(99) }) }), 'corrects the original');
    reject(sheetCorrectionResultViewSchema, result({ corrected: entry({ id: id(41), number: 'JE-2', correctsId: id(40) }) }), 'two entries');
    reject(sheetCorrectionResultViewSchema, result({ corrected: entry({ id: id(42), number: 'JE-2', correctsId: id(40), status: 'pending_approval' }) }), 'together or not at all');
    reject(sheetCorrectionResultViewSchema, result({ reversal: entry({ id: id(41), number: 'JE-1', source: 'manual', reversalOfId: id(40) }) }));
    reject(sheetCorrectionResultViewSchema, result({ corrected: entry({ id: id(42), number: 'JE-2', source: 'reversal', correctsId: id(40) }) }));
    reject(sheetCorrectionResultViewSchema, result({ reversal: entry({ id: id(41), number: 'JE-1', source: 'reversal', reversalOfId: id(40), status: 'posted' }) }));
    reject(sheetCorrectionResultViewSchema, { original: result().original });
  });
});

// ----------------------------------------------------------------------------------------------------------------- insights queries

describe('insights queries', () => {
  it('KPIs: the display currency only, PKR by default', () => {
    expect(accept(insightKpisQuerySchema, {})).toEqual({ currency: 'PKR' });
    expect(accept(insightKpisQuerySchema, { currency: '' })).toEqual({ currency: 'PKR' });
    expect(accept(insightKpisQuerySchema, { currency: 'USD' })).toEqual({ currency: 'USD' });
    reject(insightKpisQuerySchema, { currency: 'EUR' });
    reject(insightKpisQuerySchema, { currency: 'usd' });
    reject(insightKpisQuerySchema, { currency: ['PKR', 'USD'] });
    expect(accept(insightKpisQuerySchema, { from: '2020-01-01', top: '5' })).toEqual({ currency: 'PKR' }); // no range: always this month and today
  });

  it('series: from and to are optional, the currency is PKR unless USD is asked for', () => {
    expect(accept(insightRangeQuerySchema, {})).toEqual({ from: undefined, to: undefined, currency: 'PKR' });
    expect(accept(insightRangeQuerySchema, { from: '2026-06-01', to: '2026-11-19', currency: 'USD' })).toEqual({ from: '2026-06-01', to: '2026-11-19', currency: 'USD' });
    accept(insightRangeQuerySchema, { from: '2026-06-01' });
    accept(insightRangeQuerySchema, { to: '2026-06-01' });
  });

  it('series: refuses bad days, a reversed range and a range of more than 3,660 days', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '11/19/2026', 'yesterday', '2026-11-19T10:00:00Z']) reject(insightRangeQuerySchema, { from: bad }, undefined, bad);
    reject(insightRangeQuerySchema, { from: '2026-11-20', to: '2026-11-19' }, 'The range ends before it starts');
    accept(insightRangeQuerySchema, { from: '2016-01-01', to: '2025-12-31' }); // 3,652 days
    accept(insightRangeQuerySchema, { from: '2016-01-01', to: '2026-01-08' }, 'exactly 3,660 days');
    reject(insightRangeQuerySchema, { from: '2016-01-01', to: '2026-01-09' }, 'longer than 3660 days'); // 3,661 days
    reject(insightRangeQuerySchema, { from: '2000-01-01', to: '2026-11-19' }, 'longer than 3660 days');
  });

  it('series: refuses a bad currency', () => {
    for (const currency of ['EUR', 'usd', 'US$', 'PKR;USD']) reject(insightRangeQuerySchema, { currency }, undefined, currency);
  });

  it('expense breakdown: top 1 to 12, default 6', () => {
    expect(accept(insightExpenseBreakdownQuerySchema, {}).top).toBe(6);
    expect(accept(insightExpenseBreakdownQuerySchema, { top: '12' }).top).toBe(12);
    expect(accept(insightExpenseBreakdownQuerySchema, { top: '1' }).top).toBe(1);
    expect(accept(insightExpenseBreakdownQuerySchema, { top: '' }).top).toBe(6);
    for (const top of ['0', '13', '-1', '2.5', 'six', '1e9', '99999999']) reject(insightExpenseBreakdownQuerySchema, { top }, undefined, top);
    reject(insightExpenseBreakdownQuerySchema, { from: '2026-11-20', to: '2026-11-19' });
  });

  it('profit by project or client, project by default', () => {
    expect(accept(insightProfitByQuerySchema, {}).by).toBe('project');
    expect(accept(insightProfitByQuerySchema, { by: 'client' }).by).toBe('client');
    expect(accept(insightProfitByQuerySchema, { by: '' }).by).toBe('project');
    for (const by of ['vendor', 'Project', 'projects', 'client,project']) reject(insightProfitByQuerySchema, { by }, undefined, by);
    expect(accept(insightProfitByQuerySchema, { currency: 'USD' }).currency).toBe('USD');
  });

  describe('drill-down', () => {
    const base = { from: '2026-11-01', to: '2026-11-30' };
    const goodKey: Record<string, string[]> = {
      'revenue-month': ['2026-11'],
      'expense-month': ['2026-06'],
      'profit-month': ['2026-12'],
      'cash-month': ['2026-01'],
      'expense-account': [id(7), 'other'],
      project: [id(8), 'none'],
      client: [id(9), 'none'],
      'aging-bucket': ['0-30', '31-60', '61-90', '90+'],
    };

    it('every kind takes its own kind of key', () => {
      for (const kind of INSIGHT_DRILL_KINDS) {
        for (const key of goodKey[kind]!) accept(insightDrillQuerySchema, { kind, key, ...base }, `${kind} ${key}`);
      }
    });

    it('defaults: PKR and the top 6; the range is optional', () => {
      expect(accept(insightDrillQuerySchema, { kind: 'expense-month', key: '2026-11' })).toEqual({ kind: 'expense-month', key: '2026-11', from: undefined, to: undefined, currency: 'PKR', top: 6 });
      expect(accept(insightDrillQuerySchema, { kind: 'expense-account', key: 'other', top: '3', currency: 'USD', ...base })).toMatchObject({ top: 3, currency: 'USD' });
    });

    it('a key that does not fit the kind is refused', () => {
      const bad: [string, string][] = [
        ['revenue-month', 'Nov'],
        ['revenue-month', '2026-13'],
        ['revenue-month', '2026-11-01'],
        ['expense-month', id(1)],
        ['cash-month', 'other'],
        ['expense-account', 'none'],
        ['expense-account', '5300'],
        ['project', 'other'],
        ['project', 'ACME-WEB'],
        ['client', '123'],
        ['aging-bucket', '0-31'],
        ['aging-bucket', '90'],
        ['aging-bucket', id(1)],
      ];
      for (const [kind, key] of bad) reject(insightDrillQuerySchema, { kind, key, ...base }, undefined, `${kind} ${key}`);
    });

    it('a key that tries to be a path or markup is refused for every kind', () => {
      for (const kind of INSIGHT_DRILL_KINDS) {
        for (const key of ['../../etc/passwd', '<script>alert(1)</script>', "' or 1=1 --", 'x'.repeat(61), '', ' ', '2026-11\u0000', '/']) {
          reject(insightDrillQuerySchema, { kind, key, ...base }, undefined, `${kind} ${JSON.stringify(key)}`);
        }
      }
    });

    it('refuses an unknown kind, a missing kind or key, a reversed or over-long range, a bad currency or top', () => {
      reject(insightDrillQuerySchema, { kind: 'revenue', key: '2026-11', ...base });
      reject(insightDrillQuerySchema, { key: '2026-11', ...base });
      reject(insightDrillQuerySchema, { kind: 'expense-month', ...base });
      reject(insightDrillQuerySchema, { kind: 'expense-month', key: '2026-11', from: '2026-11-30', to: '2026-11-01' }, 'The range ends before it starts');
      reject(insightDrillQuerySchema, { kind: 'expense-month', key: '2026-11', from: '2000-01-01', to: '2026-11-30' }, 'longer than 3660 days');
      reject(insightDrillQuerySchema, { kind: 'expense-month', key: '2026-11', currency: 'EUR' });
      reject(insightDrillQuerySchema, { kind: 'expense-account', key: 'other', top: '13' });
    });
  });
});

// ----------------------------------------------------------------------------------------------------------------- insights views

/** A PKR answer (the default): rate 1.000000, no rate day, no separate PKR figures. */
const inPkr = (body: object, extra: Record<string, unknown> = {}) => ({ currency: 'PKR', rate: '1.000000', rateDate: null, ...body, pkr: null, ...extra });
/** A USD answer at the design's rate of 283.50 (saved on 19 Nov 2026): the converted body and the exact PKR body. */
const inUsd = (shown: object, pkrBody: object, extra: Record<string, unknown> = {}) => ({ currency: 'USD', rate: '283.500000', rateDate: '2026-11-19', ...shown, pkr: pkrBody, ...extra });

describe('KPI cards (insightKpisViewSchema)', () => {
  const inPkrBody = {
    asOf: '2026-11-19',
    cash: '4250000.00',
    cashDelta: 12.5,
    revenue: '2468500.00',
    revenueDelta: 76.3,
    expenses: '413000.00',
    expensesDelta: -3.2,
    profit: '2055500.00',
    profitDelta: null,
    unpaidInvoices: '640000.00',
    unpaidCount: 4,
    overdueCount: 1,
  };
  /** Each figure converted on its own from its PKR figure at 283.50; the changes, counts and day are the same. */
  const inUsdBody = { ...inPkrBody, cash: '14991.18', revenue: '8707.23', expenses: '1456.79', profit: '7250.44', unpaidInvoices: '2257.50' };
  const kpis = (changes: Record<string, unknown> = {}) => inPkr({ ...inPkrBody, ...changes });

  it('five cards in PKR, with deltas that are numbers or null', () => {
    accept(insightKpisViewSchema, kpis());
    accept(insightKpisViewSchema, kpis({ cashDelta: null, revenueDelta: null, expensesDelta: null }));
    accept(insightKpisViewSchema, kpis({ cash: '-1200.00', profit: '-50.00' }));
    expect(accept(insightKpisViewSchema, kpis()).pkr).toBeNull();
  });

  it('a USD view carries the exact PKR figures and the rate, and every USD figure is its PKR figure converted', () => {
    const parsed = accept(insightKpisViewSchema, inUsd(inUsdBody, inPkrBody));
    expect(parsed.pkr?.cash).toBe('4250000.00');
    expect(parsed.rate).toBe('283.500000');
    reject(insightKpisViewSchema, { ...inUsd(inUsdBody, inPkrBody), pkr: null }, 'carries the exact PKR figures');
    reject(insightKpisViewSchema, inUsd(inUsdBody, inPkrBody, { rateDate: null }), 'says on which day');
    reject(insightKpisViewSchema, inUsd(inUsdBody, inPkrBody, { rate: '0.000000' }), 'rate above zero');
    reject(insightKpisViewSchema, inUsd({ ...inUsdBody, revenue: '8707.24' }, inPkrBody), 'gives 8707.23');
    reject(insightKpisViewSchema, inUsd({ ...inUsdBody, cash: '4250000.00' }, inPkrBody), 'gives 14991.18'); // PKR figure left unconverted
    reject(insightKpisViewSchema, inUsd(inUsdBody, { ...inPkrBody, unpaidCount: 5 }), 'must be the same in the PKR copy');
    reject(insightKpisViewSchema, inUsd(inUsdBody, { ...inPkrBody, revenueDelta: 70 }), 'must be the same in the PKR copy');
    reject(insightKpisViewSchema, inUsd(inUsdBody, (({ cash: _removed, ...rest }) => rest)(inPkrBody)), undefined, 'a PKR body with a field missing');
  });

  it('a PKR view has the rate 1.000000, no rate day and no separate PKR figures', () => {
    reject(insightKpisViewSchema, inPkr(inPkrBody, { rate: '283.500000' }), 'rate 1.000000');
    reject(insightKpisViewSchema, inPkr(inPkrBody, { rateDate: '2026-11-19' }), 'no rate day');
    reject(insightKpisViewSchema, inPkr(inPkrBody, { pkr: inPkrBody }), 'pkr is null');
  });

  it('a delta has one decimal; counts are whole numbers; overdue is part of unpaid', () => {
    accept(insightKpisViewSchema, kpis({ revenueDelta: 25 }));
    accept(insightKpisViewSchema, kpis({ revenueDelta: -101.1 }));
    accept(insightKpisViewSchema, kpis({ revenueDelta: 0 }));
    reject(insightKpisViewSchema, kpis({ revenueDelta: 25.05 }), 'one decimal');
    reject(insightKpisViewSchema, kpis({ revenueDelta: Number.NaN }));
    reject(insightKpisViewSchema, kpis({ revenueDelta: Number.POSITIVE_INFINITY }));
    reject(insightKpisViewSchema, kpis({ revenueDelta: '+25.0' }));
    reject(insightKpisViewSchema, kpis({ unpaidCount: 1.5 }));
    reject(insightKpisViewSchema, kpis({ unpaidCount: -1 }));
    reject(insightKpisViewSchema, kpis({ overdueCount: 5 }), 'part of the unpaid');
  });

  it('money is a string with two decimals', () => {
    for (const bad of ['4250000', '4250000.5', 4250000, null, '4,250,000.00']) reject(insightKpisViewSchema, kpis({ cash: bad }), undefined, String(bad));
    reject(insightKpisViewSchema, kpis({ asOf: '2026-11-31' }));
    reject(insightKpisViewSchema, { ...kpis(), currency: 'EUR' });
  });
});

describe('series (revenue and expenses, profit trend, cash)', () => {
  const months = ['2026-09', '2026-10', '2026-11'];
  const seriesPkr = {
    months,
    revenue: ['1400000.00', '1800000.00', '2468500.00'],
    otherIncome: ['0.00', '-1200.00', '0.00'],
    expenses: ['900000.00', '975000.00', '413000.00'],
    profit: ['500000.00', '823800.00', '2055500.00'],
  };
  /** Each month converted on its own at 283.50. */
  const seriesUsd = {
    months,
    revenue: ['4938.27', '6349.21', '8707.23'],
    otherIncome: ['0.00', '-4.23', '0.00'],
    expenses: ['3174.60', '3439.15', '1456.79'],
    profit: ['1763.67', '2905.82', '7250.44'],
  };
  const series = (changes: Record<string, unknown> = {}) => inPkr({ ...seriesPkr, ...changes });

  it('revenue and expenses: parallel arrays with one value per month', () => {
    accept(insightRevenueExpenseViewSchema, series());
    accept(insightRevenueExpenseViewSchema, inPkr({ months: ['2026-11'], revenue: ['0.00'], otherIncome: ['0.00'], expenses: ['0.00'], profit: ['0.00'] }));
  });

  it('a USD series carries the exact PKR series and every month is converted on its own', () => {
    const parsed = accept(insightRevenueExpenseViewSchema, inUsd(seriesUsd, seriesPkr));
    expect(parsed.pkr?.revenue).toEqual(seriesPkr.revenue);
    reject(insightRevenueExpenseViewSchema, inUsd(seriesUsd, seriesPkr, { pkr: null }), 'carries the exact PKR figures');
    reject(insightRevenueExpenseViewSchema, inUsd({ ...seriesUsd, profit: ['1763.70', '2905.82', '7250.44'] }, seriesPkr), 'gives 1763.67');
    reject(insightRevenueExpenseViewSchema, inUsd({ ...seriesUsd, months: ['2026-08', '2026-10', '2026-11'] }, seriesPkr), 'must be the same in the PKR copy');
    reject(insightRevenueExpenseViewSchema, inUsd(seriesUsd, { ...seriesPkr, revenue: ['1400000.00', '1800000.00'], months: months.slice(0, 2), otherIncome: ['0.00', '0.00'], expenses: ['1.00', '1.00'], profit: ['1.00', '1.00'] }));
  });

  it('refuses arrays of different lengths, repeated months and bad months', () => {
    reject(insightRevenueExpenseViewSchema, series({ revenue: ['1.00'] }), 'one value per month');
    reject(insightRevenueExpenseViewSchema, series({ profit: ['1.00', '2.00'] }), 'one value per month');
    reject(insightRevenueExpenseViewSchema, series({ months: ['2026-09', '2026-09', '2026-11'] }), 'listed once');
    reject(insightRevenueExpenseViewSchema, series({ months: ['2026-9', '2026-10', '2026-11'] }));
    reject(insightRevenueExpenseViewSchema, series({ months: [] }));
    reject(insightRevenueExpenseViewSchema, series({ revenue: ['1400000', '1800000.00', '2468500.00'] }));
    reject(insightRevenueExpenseViewSchema, series({ revenue: undefined }));
  });

  it('at most 122 months', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => `${2016 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`);
    const zeros = (n: number) => Array.from({ length: n }, () => '0.00');
    const view = (n: number) => inPkr({ months: many(n), profit: zeros(n) });
    accept(insightProfitTrendViewSchema, view(INSIGHT_MAX_MONTHS));
    reject(insightProfitTrendViewSchema, view(INSIGHT_MAX_MONTHS + 1));
  });

  it('profit trend and cash have their own thin shapes', () => {
    accept(insightProfitTrendViewSchema, inPkr({ months, profit: seriesPkr.profit }));
    accept(insightProfitTrendViewSchema, inUsd({ months, profit: seriesUsd.profit }, { months, profit: seriesPkr.profit }));
    const cashPkr = { months, cash: ['3000000.00', '3900000.00', '4250000.00'] };
    accept(insightCashViewSchema, inPkr(cashPkr));
    accept(insightCashViewSchema, inUsd({ months, cash: ['10582.01', '13756.61', '14991.18'] }, cashPkr));
    reject(insightCashViewSchema, inPkr({ months, cash: ['1.00'] }), 'one value per month');
    reject(insightCashViewSchema, inUsd({ months, cash: ['10582.01', '13756.61', '14991.19'] }, cashPkr), 'gives 14991.18');
    reject(insightProfitTrendViewSchema, { currency: 'PKR', rate: '1.000000', rateDate: null, months, profit: ['1.00', '2.00', '3.00'] }, undefined, 'pkr is required (null for PKR)');
  });
});

describe('expense breakdown (insightExpenseBreakdownViewSchema)', () => {
  const slice = (n: number, amount: string, share = 1) => ({ key: id(n), code: '5100', name: `Account ${n}`, amount, share });
  const everythingElse = (amount: string, share = 1) => ({ key: 'other', code: null, name: 'Everything else', amount, share });
  /** Design 4.3: top 2 of Salary 900,000.00, Office 45,000.00, Software 30,000.00. */
  const breakdownPkr = {
    total: '975000.00',
    notShown: '0.00',
    slices: [
      { key: id(10), code: '5100', name: 'Salaries', amount: '900000.00', share: 92.3 },
      { key: id(11), code: '5200', name: 'Office', amount: '45000.00', share: 4.6 },
      everythingElse('30000.00', 3.1),
    ],
  };
  /** The same at rate 283.50: each slice and the total converted on their own (the slices add up to 3,439.15 here by luck). */
  const breakdownUsd = {
    total: '3439.15',
    notShown: '0.00',
    slices: [
      { key: id(10), code: '5100', name: 'Salaries', amount: '3174.60', share: 92.3 },
      { key: id(11), code: '5200', name: 'Office', amount: '158.73', share: 4.6 },
      everythingElse('105.82', 3.1),
    ],
  };
  const breakdown = (changes: Record<string, unknown> = {}) => inPkr({ ...breakdownPkr, ...changes });

  it('design example: the slices add up to PKR 975,000.00; at rate 283.50 the total shows as USD 3,439.15', () => {
    accept(insightExpenseBreakdownViewSchema, breakdown());
    const converted = accept(insightExpenseBreakdownViewSchema, inUsd(breakdownUsd, breakdownPkr));
    expect(converted.total).toBe('3439.15');
    expect(converted.pkr?.total).toBe('975000.00');
  });

  it('USD slices may differ from the USD total by a few cents; only the PKR figures add up to the cent', () => {
    // 3 slices of PKR 100.00 each at 283.50: 0.35 each, 1.06 for the total of 300 PKR (1.0582...), so the slices add up to 1.05
    const pkrBody = { total: '300.00', notShown: '0.00', slices: [slice(1, '100.00'), slice(2, '100.00'), slice(3, '100.00')] };
    const usdBody = { total: '1.06', notShown: '0.00', slices: [slice(1, '0.35'), slice(2, '0.35'), slice(3, '0.35')] };
    accept(insightExpenseBreakdownViewSchema, inUsd(usdBody, pkrBody));
  });

  it('the slices plus notShown must add up to the total (invariant I2), in exact PKR', () => {
    reject(insightExpenseBreakdownViewSchema, breakdown({ total: '975000.01' }), 'add up to the total');
    reject(insightExpenseBreakdownViewSchema, breakdown({ notShown: '-100.00' }), 'add up to the total');
    accept(insightExpenseBreakdownViewSchema, breakdown({ notShown: '-100.00', total: '974900.00' }));
    accept(insightExpenseBreakdownViewSchema, breakdown({ slices: [], total: '0.00' }));
    reject(insightExpenseBreakdownViewSchema, inUsd(breakdownUsd, { ...breakdownPkr, total: '975000.01' }), 'add up to the total');
  });

  it('"other" is one slice and comes last; no more than the top 12 and one other', () => {
    const thirteen = Array.from({ length: 13 }, (_, i) => slice(i + 1, '1.00'));
    accept(insightExpenseBreakdownViewSchema, breakdown({ slices: [...thirteen.slice(0, 12), everythingElse('1.00')], total: '13.00' }));
    reject(insightExpenseBreakdownViewSchema, breakdown({ slices: [...thirteen, slice(14, '1.00')], total: '14.00' }));
    const last = breakdownPkr.slices[2]!;
    reject(insightExpenseBreakdownViewSchema, breakdown({ slices: [last, breakdownPkr.slices[0], breakdownPkr.slices[1]] }), 'comes last');
    reject(insightExpenseBreakdownViewSchema, breakdown({ slices: [last, last], total: '60000.00' }), 'comes last');
  });

  it('a slice is an account id (or other) with a name and a share between 0 and 100', () => {
    reject(insightExpenseBreakdownViewSchema, breakdown({ slices: [{ ...slice(1, '1.00'), key: '5100' }], total: '1.00' }));
    reject(insightExpenseBreakdownViewSchema, breakdown({ slices: [slice(1, '1.00', 100.5)], total: '1.00' }));
    reject(insightExpenseBreakdownViewSchema, breakdown({ slices: [slice(1, '1.00', -1)], total: '1.00' }));
    reject(insightExpenseBreakdownViewSchema, breakdown({ slices: [{ ...slice(1, '1.00'), name: '' }], total: '1.00' }));
    accept(insightExpenseBreakdownViewSchema, breakdown({ slices: [slice(1, '1.00', 100)], total: '1.00' }));
  });

  it('a USD view needs its PKR figures and each USD figure must be its PKR figure converted', () => {
    reject(insightExpenseBreakdownViewSchema, inUsd(breakdownUsd, breakdownPkr, { pkr: null }), 'carries the exact PKR figures');
    reject(insightExpenseBreakdownViewSchema, inUsd({ ...breakdownUsd, total: '3439.16' }, breakdownPkr), 'gives 3439.15');
    reject(insightExpenseBreakdownViewSchema, inUsd({ ...breakdownUsd, slices: breakdownUsd.slices.map((s, i) => (i === 0 ? { ...s, amount: '3174.61' } : s)) }, breakdownPkr), 'gives 3174.60');
    reject(insightExpenseBreakdownViewSchema, inUsd({ ...breakdownUsd, slices: breakdownUsd.slices.map((s, i) => (i === 1 ? { ...s, share: 5 } : s)) }, breakdownPkr), 'must be the same in the PKR copy');
    reject(insightExpenseBreakdownViewSchema, inUsd({ ...breakdownUsd, slices: breakdownUsd.slices.slice(0, 2) }, breakdownPkr), 'has 2 values and its PKR copy has 3');
  });
});

describe('unpaid invoices by age (insightArAgingViewSchema)', () => {
  const bucket = (key: string, label: string, amount: string, count: number) => ({ key, label, amount, count });
  const agingPkr = {
    asOf: '2026-11-19',
    total: '640000.00',
    openCount: 5,
    overdueCount: 2,
    buckets: [
      bucket('0-30', '0 to 30 days', '200000.00', 2),
      bucket('31-60', '31 to 60 days', '150000.00', 1),
      bucket('61-90', '61 to 90 days', '90000.00', 1),
      bucket('90+', 'Over 90 days', '200000.00', 1),
    ],
  };
  const agingUsd = {
    ...agingPkr,
    total: '2257.50',
    buckets: [
      bucket('0-30', '0 to 30 days', '705.47', 2),
      bucket('31-60', '31 to 60 days', '529.10', 1),
      bucket('61-90', '61 to 90 days', '317.46', 1),
      bucket('90+', 'Over 90 days', '705.47', 1),
    ],
  };
  const aging = (changes: Record<string, unknown> = {}) => inPkr({ ...agingPkr, ...changes });

  it('M9 four buckets by issue date, in order, adding up to the total and to the open invoices', () => {
    accept(insightArAgingViewSchema, aging());
    accept(insightArAgingViewSchema, aging({ total: '0.00', openCount: 0, overdueCount: 0, buckets: agingPkr.buckets.map((b) => ({ ...b, amount: '0.00', count: 0 })) }));
  });

  it('a USD view carries the PKR view and every bucket is converted on its own', () => {
    accept(insightArAgingViewSchema, inUsd(agingUsd, agingPkr));
    reject(insightArAgingViewSchema, inUsd({ ...agingUsd, total: '2257.51' }, agingPkr), 'gives 2257.50');
    reject(insightArAgingViewSchema, inUsd({ ...agingUsd, buckets: agingUsd.buckets.map((b, i) => (i === 3 ? { ...b, amount: '705.46' } : b)) }, agingPkr), 'gives 705.47');
    reject(insightArAgingViewSchema, inUsd({ ...agingUsd, openCount: 4 }, agingPkr), 'must be the same in the PKR copy');
  });

  it('the bucket rules', () => {
    reject(insightArAgingViewSchema, aging({ buckets: agingPkr.buckets.slice(0, 3) }));
    reject(insightArAgingViewSchema, aging({ buckets: [...agingPkr.buckets].reverse() }), 'in that order');
    reject(insightArAgingViewSchema, aging({ buckets: agingPkr.buckets.map((b, i) => (i === 3 ? { ...b, key: '91+' } : b)) }));
    reject(insightArAgingViewSchema, aging({ buckets: agingPkr.buckets.map((b, i) => (i === 0 ? { ...b, count: -1 } : b)) }));
    reject(insightArAgingViewSchema, aging({ total: '640000.01' }), 'buckets add up to the total');
    reject(insightArAgingViewSchema, aging({ openCount: 6 }), 'count every open invoice');
    reject(insightArAgingViewSchema, aging({ overdueCount: 6 }), 'part of the open ones');
    reject(insightArAgingViewSchema, aging({ asOf: '2026-11-31' }));
  });
});

describe('profit by project or client (insightProfitByViewSchema)', () => {
  const row = (n: number, label: string, revenue: string, costs: string, profit: string) => ({ key: id(n), label, revenue, costs, profit });
  const profitPkr = {
    by: 'project',
    rows: [
      row(20, 'Harbor redesign', '1200000.00', '300000.00', '900000.00'),
      row(21, 'Acme website', '800000.00', '650000.00', '150000.00'),
      row(22, 'Old retainer', '50000.00', '120000.00', '-70000.00'),
    ],
    untagged: { key: null, label: 'Not tagged', revenue: '468500.00', costs: '413000.00', profit: '55500.00' },
  };
  /** Each figure converted on its own at 283.50. */
  const profitUsd = {
    by: 'project',
    rows: [
      row(20, 'Harbor redesign', '4232.80', '1058.20', '3174.60'),
      row(21, 'Acme website', '2821.87', '2292.77', '529.10'),
      row(22, 'Old retainer', '176.37', '423.28', '-246.91'),
    ],
    untagged: { key: null, label: 'Not tagged', revenue: '1652.56', costs: '1456.79', profit: '195.77' },
  };
  const byProject = (changes: Record<string, unknown> = {}) => inPkr({ ...profitPkr, ...changes });

  it('rows sorted high to low, the lines without a project or client separate with key null', () => {
    accept(insightProfitByViewSchema, byProject());
    accept(insightProfitByViewSchema, byProject({ by: 'client' }));
    accept(insightProfitByViewSchema, byProject({ rows: [] }));
  });

  it('refuses rows that are not sorted by profit, a bad key and an untagged row with a key', () => {
    const rows = profitPkr.rows;
    reject(insightProfitByViewSchema, byProject({ rows: [rows[1], rows[0], rows[2]] }), 'sorted by profit');
    reject(insightProfitByViewSchema, byProject({ rows: [{ ...rows[0], key: 'none' }] }));
    reject(insightProfitByViewSchema, byProject({ rows: [{ ...rows[0], key: null }] }));
    reject(insightProfitByViewSchema, byProject({ untagged: { ...profitPkr.untagged, key: id(1) } }));
    reject(insightProfitByViewSchema, byProject({ by: 'vendor' }));
    reject(insightProfitByViewSchema, byProject({ untagged: undefined }));
  });

  it('ties are fine', () => {
    const rows = profitPkr.rows;
    accept(insightProfitByViewSchema, byProject({ rows: [rows[0], { ...rows[0], key: id(30), label: 'Twin' }] }));
  });

  it('USD: the PKR view comes with it, and the order is judged on the exact PKR profit', () => {
    accept(insightProfitByViewSchema, inUsd(profitUsd, profitPkr));
    reject(insightProfitByViewSchema, inUsd(profitUsd, profitPkr, { pkr: null }), 'carries the exact PKR figures');
    reject(insightProfitByViewSchema, inUsd({ ...profitUsd, untagged: { ...profitUsd.untagged, profit: '195.78' } }, profitPkr), 'gives 195.77');
    reject(insightProfitByViewSchema, inUsd({ ...profitUsd, rows: profitUsd.rows.map((r, i) => (i === 0 ? { ...r, label: 'Renamed' } : r)) }, profitPkr), 'must be the same in the PKR copy');
    reject(insightProfitByViewSchema, inUsd(profitUsd, { ...profitPkr, rows: [profitPkr.rows[1], profitPkr.rows[0], profitPkr.rows[2]] }), undefined, 'a PKR copy in the wrong order');
  });
});

describe('drill-down list (insightDrillViewSchema)', () => {
  const line = (n: number, amount: string, extra: Record<string, unknown> = {}) => ({
    lineId: id(100 + n),
    entryId: id(200 + n),
    entryNumber: `JE-2026-00${40 + n}`,
    date: '2026-11-03',
    accountCode: '5300',
    accountName: 'Software',
    description: 'Internet top-up',
    partyName: null,
    amount,
    ...extra,
  });
  /** November software expense after design example C: +15,000.00 (original) -15,000.00 (reversal) +12,500.00 (corrected copy) = 12,500.00. */
  const drill = (extra: Record<string, unknown> = {}) => ({
    kind: 'expense-month',
    key: '2026-11',
    title: 'Expenses in November 2026',
    from: '2026-11-01',
    to: '2026-11-30',
    currency: 'PKR',
    rate: '1.000000',
    rateDate: null,
    count: 3,
    truncated: false,
    total: { pkr: '12500.00', display: '12500.00' },
    items: [line(2, '12500.00'), line(1, '-15000.00'), line(0, '15000.00')],
    ...extra,
  });
  const usdHeader = { currency: 'USD', rate: '283.500000', rateDate: '2026-11-19' };

  it('every kind that lists lines', () => {
    for (const [kind, key] of [['revenue-month', '2026-11'], ['expense-month', '2026-11'], ['profit-month', '2026-11'], ['cash-month', '2026-11'], ['expense-account', id(7)], ['expense-account', 'other'], ['project', id(8)], ['client', 'none']] as const) {
      accept(insightDrillViewSchema, drill({ kind, key }), `${kind} ${key}`);
    }
  });

  it('the lines add up to the PKR total exactly (invariant I5)', () => {
    reject(insightDrillViewSchema, drill({ total: { pkr: '12500.01', display: '12500.01' } }), 'add up to the PKR total');
    reject(insightDrillViewSchema, drill({ items: [line(1, '12500.00')], count: 1, total: { pkr: '12500.01', display: '12500.01' } }), 'add up to the PKR total');
    accept(insightDrillViewSchema, drill({ items: [], count: 0, total: { pkr: '0.00', display: '0.00' } }));
  });

  it('the converted total is shown next to the PKR one and the lines stay in PKR', () => {
    accept(insightDrillViewSchema, drill({ ...usdHeader, total: { pkr: '12500.00', display: '44.09' } }));
    reject(insightDrillViewSchema, drill({ ...usdHeader, total: { pkr: '12500.00', display: '44.10' } }), 'should be 44.09');
    reject(insightDrillViewSchema, drill({ ...usdHeader, total: { pkr: '12500.00', display: '12500.00' } }), 'should be 44.09');
    reject(insightDrillViewSchema, drill({ total: { pkr: '12500.00', display: '44.09' } }), 'display total is the PKR total');
    reject(insightDrillViewSchema, drill({ ...usdHeader, rateDate: null, total: { pkr: '12500.00', display: '44.09' } }), 'says on which day');
    reject(insightDrillViewSchema, drill({ ...usdHeader, rate: '0.000000', total: { pkr: '12500.00', display: '44.09' } }), 'rate above zero');
    reject(insightDrillViewSchema, drill({ rate: '283.500000' }), 'rate 1.000000');
    reject(insightDrillViewSchema, drill({ rateDate: '2026-11-19' }), 'no rate day');
  });

  it('a half cent rounds away from zero, like every other figure of the graphs (PKR 0.01 at rate 2 is USD 0.005)', () => {
    const atRate2 = { currency: 'USD', rate: '2.000000', rateDate: '2026-11-19' };
    accept(insightDrillViewSchema, drill({ ...atRate2, count: 1, items: [line(1, '0.01')], total: { pkr: '0.01', display: '0.01' } }));
    accept(insightDrillViewSchema, drill({ ...atRate2, count: 1, items: [line(1, '-0.01')], total: { pkr: '-0.01', display: '-0.01' } }));
    reject(insightDrillViewSchema, drill({ ...atRate2, count: 1, items: [line(1, '0.01')], total: { pkr: '0.01', display: '0.00' } }), 'should be 0.01');
    accept(insightDrillViewSchema, drill({ ...atRate2, count: 1, items: [line(1, '0.03')], total: { pkr: '0.03', display: '0.02' } })); // 0.015 rounds up
    reject(insightDrillViewSchema, drill({ ...atRate2, count: 1, items: [line(1, '0.02')], total: { pkr: '0.02', display: '0.02' } }), 'should be 0.01'); // 0.01 exactly
  });

  it('the range is a range', () => {
    reject(insightDrillViewSchema, drill({ from: '2026-12-01', to: '2026-11-30' }), 'ends before it starts');
    reject(insightDrillViewSchema, drill({ from: undefined }));
  });

  it('a list that is cut says so and its total is still the exact total', () => {
    accept(insightDrillViewSchema, drill({ truncated: true, count: 5, total: { pkr: '99999.00', display: '99999.00' } }));
    reject(insightDrillViewSchema, drill({ truncated: true, count: 3 }), 'more lines behind it');
    reject(insightDrillViewSchema, drill({ count: 5 }), 'shows every line');
  });

  it('at most 1,000 lines', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => line(i, '0.00', { lineId: id(1000 + i), entryId: id(5000 + i) }));
    accept(insightDrillViewSchema, drill({ items: many(INSIGHT_DRILL_MAX_LINES), count: INSIGHT_DRILL_MAX_LINES, total: { pkr: '0.00', display: '0.00' } }));
    reject(insightDrillViewSchema, drill({ items: many(INSIGHT_DRILL_MAX_LINES + 1), count: INSIGHT_DRILL_MAX_LINES + 1, total: { pkr: '0.00', display: '0.00' } }));
  });

  it('the key fits the kind', () => {
    reject(insightDrillViewSchema, drill({ key: 'Nov' }), 'a month');
    reject(insightDrillViewSchema, drill({ kind: 'client', key: '2026-11' }));
  });

  describe('aging bucket: a list of invoices', () => {
    const invoice = (n: number, open: string) => ({ invoiceId: id(300 + n), number: `INV-2026-00${10 + n}`, partyName: 'Acme Ltd', issueDate: '2026-09-15', dueDate: '2026-10-15', ageDays: 65, open, entryId: id(400 + n) });
    /** The aging list is "as at" a day: it has `asOf`, not a range. */
    const aging = (extra: Record<string, unknown> = {}) => ({
      kind: 'aging-bucket',
      key: '61-90',
      title: 'Unpaid invoices aged 61 to 90 days',
      asOf: '2026-11-19',
      currency: 'PKR',
      rate: '1.000000',
      rateDate: null,
      count: 2,
      truncated: false,
      total: { pkr: '90000.00', display: '90000.00' },
      items: [invoice(1, '60000.00'), invoice(2, '30000.00')],
      ...extra,
    });

    it('invoices with their open PKR amount; they add up to the total', () => {
      accept(insightDrillViewSchema, aging());
      accept(insightDrillViewSchema, aging({ items: [{ ...invoice(1, '90000.00'), entryId: null }], count: 1 }));
      accept(insightDrillViewSchema, aging({ ...usdHeader, total: { pkr: '90000.00', display: '317.46' } }));
      reject(insightDrillViewSchema, aging({ total: { pkr: '90000.01', display: '90000.01' } }), 'add up to the PKR total');
      reject(insightDrillViewSchema, aging({ ...usdHeader, total: { pkr: '90000.00', display: '317.45' } }), 'should be 317.46');
    });

    it('the list holds invoices for this kind and lines for the others', () => {
      reject(insightDrillViewSchema, aging({ items: [line(1, '90000.00')], count: 1 }));
      reject(insightDrillViewSchema, drill({ items: [invoice(1, '12500.00')], count: 1 }));
      reject(insightDrillViewSchema, aging({ key: '2026-11' }));
      reject(insightDrillViewSchema, aging({ key: '91+' }));
      reject(insightDrillViewSchema, aging({ asOf: undefined }));
      reject(insightDrillViewSchema, aging({ items: [{ ...invoice(1, '90000.00'), ageDays: -1 }], count: 1 }));
    });
  });

  it('an unknown kind is refused', () => {
    reject(insightDrillViewSchema, drill({ kind: 'revenue' }));
    reject(insightDrillViewSchema, drill({ kind: undefined }));
  });
});

// ----------------------------------------------------------------------------------------------------------------- EntryView

describe('EntryView additions of design 5.6 (ledger.ts)', () => {
  const source = readFileSync(join(__dirname, 'ledger.ts'), 'utf8');
  const entryView = source.slice(source.indexOf('export interface EntryView'), source.indexOf('export interface ReceiptView'));

  it('five new fields, all optional and nullable, in the EntryView interface', () => {
    for (const field of ['correctsId', 'correctsNumber', 'correctedById', 'correctedByNumber', 'approvalWaitsForNumber']) {
      expect(entryView, field).toMatch(new RegExp(`^\\s+${field}\\?: string \\| null;$`, 'm'));
    }
  });

  it('the Module 10 and Module 9 fields are still there, unchanged', () => {
    for (const field of ['reversalOfId: string | null;', 'reversedByNumber: string | null;', 'lines: EntryLineView[];', 'events: EntryEventView[];', 'receipts: ReceiptView[];', 'canApprove: boolean;']) {
      expect(entryView, field).toContain(field);
    }
    expect(source).toContain('statementRole: FinancialStatementRole | null;');
  });
});

// ----------------------------------------------------------------------------------------------------------------- no clashes

/** Every name a contracts file exports, types and interfaces included (those do not exist at run time, so the source is read). */
function exportedNames(text: string): string[] {
  const names = new Set<string>();
  for (const m of text.matchAll(/^export\s+(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:const|let|var|function|class|enum|interface|type)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]!);
  for (const m of text.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}/gm)) {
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
  const sheetNames = exportedNames(readFileSync(join(dir, 'sheet.ts'), 'utf8'));
  const moneyNames = exportedNames(readFileSync(join(dir, 'money-math.ts'), 'utf8'));

  it('reads this file and the others', () => {
    expect(files).toEqual(expect.arrayContaining(['ledger.ts', 'statements.ts', 'events.ts', 'sheet.ts', 'money-math.ts', 'shared.ts']));
    expect(sheetNames.length).toBeGreaterThan(100);
    expect(sheetNames).toContain('SheetRowView'); // a type: found only because the source is read
    expect(sheetNames).toContain('InsightDrillView');
    expect(sheetNames).toContain('SheetCorrectionResultView'); // an interface
    expect(moneyNames).toEqual(expect.arrayContaining(['toPaisa', 'fromPaisa', 'aggregate', 'AggFn', 'MONEY_MATH_VECTORS']));
  });

  it('sheet.ts exports no name that another contracts file exports', () => {
    const clashes: string[] = [];
    for (const file of files.filter((f) => f !== 'sheet.ts')) {
      const others = new Set(exportedNames(readFileSync(join(dir, file), 'utf8')));
      for (const name of sheetNames) if (others.has(name)) clashes.push(`${name} (also in ${file})`);
    }
    expect(clashes).toEqual([]);
  });

  it('money-math.ts exports no name that another contracts file exports', () => {
    const clashes: string[] = [];
    for (const file of files.filter((f) => f !== 'money-math.ts')) {
      const others = new Set(exportedNames(readFileSync(join(dir, file), 'utf8')));
      for (const name of moneyNames) if (others.has(name)) clashes.push(`${name} (also in ${file})`);
    }
    expect(clashes).toEqual([]);
  });

  it('every name of sheet.ts starts with Sheet or Insight (any case style)', () => {
    const allowed = /^(?:Sheet|sheet|SHEET_|Insight|insight|INSIGHT_)/;
    expect(sheetNames.filter((n) => !allowed.test(n))).toEqual([]);
  });

  it('money-math.ts exports exactly the design names and a vector table', () => {
    expect([...moneyNames].sort()).toEqual(['AggFn', 'MONEY_AGG_FNS', 'MONEY_MATH_VECTORS', 'aggregate', 'avgMoney', 'countMoney', 'fromPaisa', 'maxMoney', 'minMoney', 'sumMoney', 'toPaisa']);
  });

  it('leaves the bank-statement, profit, aging and entry names of ledger.ts alone', () => {
    const ledger = new Set(exportedNames(readFileSync(join(dir, 'ledger.ts'), 'utf8')));
    for (const name of ['StatementLineView', 'ProfitView', 'AgingView', 'EntryView', 'EntryLineView', 'entryListQuerySchema', 'reverseEntrySchema']) {
      expect(ledger.has(name), name).toBe(true);
      expect(sheetNames, name).not.toContain(name);
    }
  });

  it('reaches the website and the server through index.ts: every run-time name is the same object there', () => {
    const all = everything as Record<string, unknown>;
    const sheetValues = Object.keys(sheet);
    expect(sheetValues.length).toBeGreaterThan(80);
    for (const name of sheetValues) expect(all[name], name).toBe((sheet as Record<string, unknown>)[name]);
    const moneyValues = Object.keys(moneyMath);
    expect(moneyValues.length).toBe(10);
    for (const name of moneyValues) expect(all[name], name).toBe((moneyMath as Record<string, unknown>)[name]);
  });

  it('index.ts has the one export line for money-math and the one for sheet', () => {
    const index = readFileSync(join(dir, 'index.ts'), 'utf8');
    expect(index.match(/export \* from '\.\/money-math';/g)).toHaveLength(1);
    expect(index.match(/export \* from '\.\/sheet';/g)).toHaveLength(1);
  });
});
