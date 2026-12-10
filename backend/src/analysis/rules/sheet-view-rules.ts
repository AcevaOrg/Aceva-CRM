/**
 * Saved views of the spreadsheet (Module 11, design 3.1, 4.7, 5.2, decisions D11). Pure: no Nest, no Prisma, no database.
 *
 * A view is a screen preference: the filters, the grid's own column filters, the sort, the column widths and frozen columns, and the
 * totals function under each column. It stores ids, codes and settings only, never money or names, so sharing a view shares no figures.
 * The definition is checked by `sheetViewDefinitionSchema` (strict: an unknown key is refused) and by `parseViewDefinition`, which also
 * keeps it within the size the database accepts (16,384 bytes of jsonb text).
 *
 * Relative ranges ("this month") are resolved when the view is OPENED, so a saved "November expenses" does not go stale:
 * `resolveRangePreset` maps each preset to `datePresets` of `common/finance-year.ts` (one date helper for the whole product).
 *
 * Who may do what (design 5.2): any holder of `sheet.view` (the route's check) saves, lists and opens views. A view is private to its
 * owner unless the owner shares it; a shared view is readable by every holder and changed only by its owner; a private view of another
 * person answers 404 (its existence is not revealed); a built-in view is code, never a row, and cannot be changed.
 */
import { z } from 'zod';
import { sheetJsonbNumberText, type AccountGroup } from '@aceva/contracts';
import { datePresets, type DayRange } from '../../common/finance-year';
import { SHEET_STATUS_FILTERS, isRealDay } from './sheet-rows-rules';
import { sheetBadRequest, sheetConflict, sheetForbidden, sheetNotFound } from './sheet-rule-error';

/* ------------------------------------------------------------------ constants */

/** The most views one person keeps (409 `view_limit`). */
export const SHEET_VIEW_LIMIT = 50;
/** A name is 3 to 80 characters after it is trimmed (a database CHECK says the same). */
export const SHEET_VIEW_NAME_MIN = 3;
export const SHEET_VIEW_NAME_MAX = 80;
/** The database refuses a definition of more than this many bytes of jsonb text. */
export const SHEET_VIEW_DEFINITION_MAX_BYTES = 16_384;
/** The grid's own filter model: at most 8 KB and 4 levels deep. */
export const SHEET_VIEW_FILTER_MODEL_MAX_BYTES = 8_192;
export const SHEET_VIEW_FILTER_MODEL_MAX_DEPTH = 4;
export const SHEET_VIEW_MAX_SORTS = 3;
export const SHEET_VIEW_MIN_WIDTH = 40;
export const SHEET_VIEW_MAX_WIDTH = 800;
/** The most ids in one filter list of a view. */
export const SHEET_VIEW_MAX_IDS = 50;
export const SHEET_VIEW_MAX_QUERY = 100;
export const BUILT_IN_VIEW_PREFIX = 'builtin:';

/** The columns of the grid, in their default order. */
export const SHEET_COLUMN_IDS = ['lock', 'date', 'entryNumber', 'account', 'description', 'client', 'project', 'employee', 'debit', 'credit', 'baseDebit', 'baseCredit', 'currency', 'status'] as const;
export type SheetColumnId = (typeof SHEET_COLUMN_IDS)[number];

/** The four amount columns: they accept every totals function. Every other column accepts only `count`. */
export const SHEET_AMOUNT_COLUMNS: readonly SheetColumnId[] = ['debit', 'credit', 'baseDebit', 'baseCredit'];

/** The "formula" under a column. */
export const SHEET_TOTAL_FUNCTIONS = ['sum', 'avg', 'count', 'min', 'max'] as const;
export type SheetTotalFunction = (typeof SHEET_TOTAL_FUNCTIONS)[number];

/** The relative ranges a view can hold. */
export const SHEET_RANGE_PRESETS = ['this_month', 'last_month', 'this_quarter', 'this_finance_year', 'last_12_months'] as const;
export type SheetRangePreset = (typeof SHEET_RANGE_PRESETS)[number];

const ACCOUNT_GROUPS = ['asset', 'liability', 'equity', 'income', 'expense'] as const satisfies readonly AccountGroup[];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A stored view stays small, so an Emp-ID has 4 to 9 digits here (the query of the rows accepts any length).
const EMP_ID = /^ACV-\d{4,9}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F-\u009F]/;
// A name may not hold control characters (a tab or a line break is turned into a space instead), zero-width characters, a
// byte-order mark or a text-direction override.
// eslint-disable-next-line no-control-regex
const NAME_FORBIDDEN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/* ------------------------------------------------------------------ jsonb size */

/**
 * The text Postgres prints for a jsonb value: like JSON but with a space after every colon and comma. The database CHECK measures
 * `octet_length(definition::text)`, which is longer than `JSON.stringify`, so the limit is checked on this text.
 */
function jsonbText(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(jsonbText).join(', ')}]`;
  if (typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${JSON.stringify(k)}: ${jsonbText(v)}`)
      .join(', ')}}`;
  }
  // jsonb prints a number as its exact digits (1e300 is 301 characters), where JSON.stringify writes "1e+300"
  if (typeof value === 'number') return Number.isFinite(value) ? sheetJsonbNumberText(value) : 'null';
  return JSON.stringify(value);
}

/** The size in bytes of the text Postgres prints for this jsonb value (UTF-8). */
export function jsonbTextBytes(value: unknown): number {
  return new TextEncoder().encode(jsonbText(value)).length;
}

/* ------------------------------------------------------------------ the grid's own filter model */

/**
 * The reason a grid filter model is refused, or null. It must be a plain object of JSON values only, at most 4 levels deep, at most
 * 8 KB, with no NUL character (jsonb cannot hold one) and no key that could reach an object's prototype.
 */
export function filterModelProblem(value: unknown): string | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'The grid filter must be an object';

  const walk = (node: unknown, depth: number): string | null => {
    if (node === null || typeof node === 'boolean') return null;
    if (typeof node === 'string') return node.includes('\u0000') ? 'The grid filter cannot hold a NUL character' : null;
    if (typeof node === 'number') return Number.isFinite(node) ? null : 'The grid filter holds a number that is not finite';
    if (typeof node !== 'object') return 'The grid filter holds a value that is not JSON';
    if (depth > SHEET_VIEW_FILTER_MODEL_MAX_DEPTH) return `The grid filter is nested more than ${SHEET_VIEW_FILTER_MODEL_MAX_DEPTH} levels`;
    if (Array.isArray(node)) {
      for (const item of node) {
        const problem = walk(item, depth + 1);
        if (problem !== null) return problem;
      }
      return null;
    }
    const proto = Object.getPrototypeOf(node);
    if (proto !== Object.prototype && proto !== null) return 'The grid filter holds a value that is not plain JSON';
    for (const [key, child] of Object.entries(node)) {
      if (FORBIDDEN_KEYS.has(key)) return `The grid filter cannot use the key "${key}"`;
      if (key.includes('\u0000')) return 'The grid filter cannot hold a NUL character';
      const problem = walk(child, depth + 1);
      if (problem !== null) return problem;
    }
    return null;
  };

  const problem = walk(value, 1);
  if (problem !== null) return problem;
  if (new TextEncoder().encode(JSON.stringify(value)).length > SHEET_VIEW_FILTER_MODEL_MAX_BYTES) return `The grid filter is more than ${SHEET_VIEW_FILTER_MODEL_MAX_BYTES / 1024} KB`;
  return null;
}

/* ------------------------------------------------------------------ the definition */

const columnId = z.enum(SHEET_COLUMN_IDS);
const day = z.string().refine(isRealDay, 'A real day like 2026-11-19');

const rangeSchema = z.union([
  z.strictObject({ preset: z.enum(SHEET_RANGE_PRESETS) }),
  z.strictObject({ from: day, to: day }).refine((r) => r.from <= r.to, { message: 'The range ends before it starts', path: ['to'] }),
]);

const idList = z
  .array(z.string().regex(UUID, 'An id like 3f2b8c1e-5d4a-4e9b-8a7c-1d2e3f4a5b6c'))
  .max(SHEET_VIEW_MAX_IDS)
  .transform((ids) => [...new Set(ids.map((id) => id.toLowerCase()))]);

const empList = z
  .array(z.string().regex(EMP_ID, 'An Emp-ID like ACV-0010'))
  .max(SHEET_VIEW_MAX_IDS)
  .transform((ids) => [...new Set(ids)]);

const filtersSchema = z.strictObject({
  status: z.enum(SHEET_STATUS_FILTERS).default('in_books'),
  range: rangeSchema.default({ preset: 'this_finance_year' }),
  account: idList.optional(),
  group: z.enum(ACCOUNT_GROUPS).optional(),
  client: idList.optional(),
  project: idList.optional(),
  emp: empList.optional(),
  currency: z.enum(['PKR', 'USD']).optional(),
  q: z
    .string()
    .trim()
    .min(1)
    .max(SHEET_VIEW_MAX_QUERY)
    .refine((v) => !CONTROL_CHARACTERS.test(v), 'The search text cannot hold control characters')
    .optional(),
});

const filterModelSchema = z
  .unknown()
  .superRefine((value, ctx) => {
    const problem = filterModelProblem(value);
    if (problem !== null) ctx.addIssue({ code: 'custom', message: problem });
  })
  .transform((value) => value as Record<string, unknown>);

const columnSettingsSchema = z.strictObject({
  width: z.number().min(SHEET_VIEW_MIN_WIDTH).max(SHEET_VIEW_MAX_WIDTH).optional(),
  pinned: z.enum(['left', 'right']).optional(),
  hidden: z.boolean().optional(),
});

/** The stored definition of a view (design 4.7). Strict: a key that is not listed is refused. */
export const sheetViewDefinitionSchema = z
  .strictObject({
    version: z.literal(1),
    filters: filtersSchema.default({ status: 'in_books', range: { preset: 'this_finance_year' } }),
    filterModel: filterModelSchema.optional(),
    sort: z.array(z.strictObject({ colId: columnId, sort: z.enum(['asc', 'desc']) })).max(SHEET_VIEW_MAX_SORTS).default([]),
    columns: z.partialRecord(columnId, columnSettingsSchema).default({}),
    columnOrder: z.array(columnId).max(SHEET_COLUMN_IDS.length).optional(),
    totals: z.partialRecord(columnId, z.enum(SHEET_TOTAL_FUNCTIONS)).default({}),
  })
  .superRefine((def, ctx) => {
    const sortIds = def.sort.map((s) => s.colId);
    if (new Set(sortIds).size !== sortIds.length) ctx.addIssue({ code: 'custom', message: 'A column is sorted twice', path: ['sort'] });
    if (def.columnOrder !== undefined && new Set(def.columnOrder).size !== def.columnOrder.length) {
      ctx.addIssue({ code: 'custom', message: 'A column is listed twice', path: ['columnOrder'] });
    }
    for (const [col, fn] of Object.entries(def.totals)) {
      if (fn !== 'count' && !SHEET_AMOUNT_COLUMNS.includes(col as SheetColumnId)) {
        ctx.addIssue({ code: 'custom', message: `The column "${col}" accepts only count; sum, avg, min and max are for the four amount columns`, path: ['totals', col] });
      }
    }
  });

export type SheetViewDefinition = z.infer<typeof sheetViewDefinitionSchema>;
export type SheetViewRange = SheetViewDefinition['filters']['range'];

interface IssueLike {
  code: string;
  message: string;
  path: ReadonlyArray<PropertyKey>;
  keys?: readonly string[];
}

/** One line per problem: `path` as dotted text and the words. A key that is not allowed gets one line of its own. */
function issueLines(issues: readonly IssueLike[]): Array<{ path: string; message: string }> {
  const lines: Array<{ path: string; message: string }> = [];
  for (const issue of issues) {
    const path = issue.path.map(String);
    if (issue.code === 'unrecognized_keys' && Array.isArray(issue.keys)) {
      const word = path[0] === 'columns' || path[0] === 'totals' ? 'column' : 'key';
      for (const key of issue.keys) lines.push({ path: [...path, key].join('.'), message: `Unknown ${word} "${key}"` });
    } else {
      lines.push({ path: path.join('.'), message: issue.message });
    }
  }
  return lines;
}

/**
 * Checks a stored or submitted definition. Returns the parsed definition (defaults filled in, id lists without repeats, `filterModel`
 * absent when null) or throws 400 `invalid_view` with `issues: [{ path, message }]`; 400 `view_too_large` when the jsonb text is
 * more than 16,384 bytes.
 */
export function parseViewDefinition(raw: unknown): SheetViewDefinition {
  // The screen sends `filterModel: null` for "no grid filter"; it is stored as absent.
  const given = raw !== null && typeof raw === 'object' && !Array.isArray(raw) && (raw as Record<string, unknown>).filterModel === null ? Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'filterModel')) : raw;
  const result = sheetViewDefinitionSchema.safeParse(given);
  if (!result.success) {
    throw sheetBadRequest('invalid_view', 'The view is not valid', { issues: issueLines(result.error.issues as unknown as readonly IssueLike[]) });
  }
  const bytes = jsonbTextBytes(result.data);
  if (bytes > SHEET_VIEW_DEFINITION_MAX_BYTES) {
    throw sheetBadRequest('view_too_large', `The view is too large (${bytes} bytes; at most ${SHEET_VIEW_DEFINITION_MAX_BYTES})`);
  }
  return result.data;
}

/* ------------------------------------------------------------------ relative ranges */

const PRESET_KEY = {
  this_month: 'thisMonth',
  last_month: 'lastMonth',
  this_quarter: 'thisQuarter',
  this_finance_year: 'financeYearToDate',
  last_12_months: 'last12Months',
} as const;

/**
 * The days of a preset: `this_month` and `this_quarter` run from their first day to today, `last_month` is the whole previous month,
 * `this_finance_year` is the finance year to date and `last_12_months` is twelve calendar months ending today. `startMonth` is
 * `finance_settings.finance_year_start_month` (default 7).
 */
export function resolveRangePreset(preset: SheetRangePreset, today: string, startMonth: number): DayRange {
  return { ...datePresets(today, startMonth)[PRESET_KEY[preset]] };
}

/** The days of a view's range: a preset is resolved against today, a fixed range is returned as it is. */
export function resolveViewRange(range: SheetViewRange, today: string, startMonth: number): DayRange {
  return 'preset' in range ? resolveRangePreset(range.preset, today, startMonth) : { from: range.from, to: range.to };
}

/* ------------------------------------------------------------------ names, limit, clash */

/**
 * The name of a view: text of 3 to 80 characters after trimming, white space runs squeezed to one space, no control, zero-width or
 * text-direction characters. Returns the name as it is stored; throws 400 `invalid_name`.
 */
export function normalizeViewName(raw: unknown): string {
  if (typeof raw !== 'string') throw sheetBadRequest('invalid_name', 'The name of a view is text');
  if (NAME_FORBIDDEN.test(raw)) throw sheetBadRequest('invalid_name', 'The name of a view cannot hold control or invisible characters');
  const name = raw.replace(/\s+/g, ' ').trim();
  const length = [...name].length;
  if (length < SHEET_VIEW_NAME_MIN || length > SHEET_VIEW_NAME_MAX) {
    throw sheetBadRequest('invalid_name', `The name of a view is ${SHEET_VIEW_NAME_MIN} to ${SHEET_VIEW_NAME_MAX} characters`);
  }
  return name;
}

/** The key two names are compared by: stored form, lower case (the database keeps `unique (owner_id, lower(name))`). */
export function viewNameKey(name: string): string {
  return normalizeViewName(name).toLowerCase();
}

/** 409 `view_limit` when the person already keeps 50 views. */
export function assertViewLimit(currentCount: number): void {
  if (currentCount >= SHEET_VIEW_LIMIT) {
    throw sheetConflict('view_limit', `You can keep at most ${SHEET_VIEW_LIMIT} saved views. Delete one first`);
  }
}

/**
 * 409 `view_name_taken` when `name` (compared without case) is already one of the person's views, or the name of a built-in view
 * (two views with one name in the list would be confusing). When a view is renamed, leave its own current name out of `taken`.
 */
export function assertViewNameFree(name: string, taken: Iterable<string>): string {
  const stored = normalizeViewName(name);
  const key = stored.toLowerCase();
  const names = [...taken].map((n) => n.replace(/\s+/g, ' ').trim().toLowerCase());
  if (names.includes(key) || BUILT_IN_VIEWS.some((v) => v.name.toLowerCase() === key)) {
    throw sheetConflict('view_name_taken', `You already have a view named "${stored}"`);
  }
  return stored;
}

/* ------------------------------------------------------------------ who may do what */

/** What the access rules need to know about a view. Built-in views have no owner. */
export interface ViewOwnership {
  builtIn?: boolean;
  shared: boolean;
  ownerEmpId: string | null;
}

/** A built-in view and a shared view are readable by every holder of `sheet.view`; a private view only by its owner. */
export function mayReadView(view: ViewOwnership, actorEmpId: string): boolean {
  return view.builtIn === true || view.shared || view.ownerEmpId === actorEmpId;
}

/** Only the owner changes or deletes a view. A built-in view is never changed. */
export function mayChangeView(view: ViewOwnership, actorEmpId: string): boolean {
  return view.builtIn !== true && view.ownerEmpId === actorEmpId;
}

/** Throws 404 when the view is a private view of someone else (its existence is not revealed). */
export function assertMayReadView(view: ViewOwnership, actorEmpId: string): void {
  if (!mayReadView(view, actorEmpId)) throw sheetNotFound('View');
}

/** Throws 409 `built_in` for a built-in view, 404 for a private view of someone else, 403 `not_owner` for a shared view of someone else. */
export function assertMayChangeView(view: ViewOwnership, actorEmpId: string): void {
  if (view.builtIn === true) throw sheetConflict('built_in', 'A built-in view cannot be changed. Save a copy with your own name');
  assertMayReadView(view, actorEmpId);
  if (view.ownerEmpId !== actorEmpId) throw sheetForbidden('not_owner', 'Only the person who saved this view can change it. Save a copy instead');
}

/** The list order of design 5.2: built-in views first, then my views, then the views others shared (each group by name). */
export function orderViews<T extends ViewOwnership & { name: string }>(views: readonly T[], actorEmpId: string): T[] {
  const rank = (v: T): number => (v.builtIn === true ? 0 : v.ownerEmpId === actorEmpId ? 1 : 2);
  const byName = (a: T, b: T): number => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0);
  return views
    .map((v, i) => ({ v, i }))
    .sort((a, b) => rank(a.v) - rank(b.v) || (rank(a.v) === 0 ? a.i - b.i : byName(a.v, b.v)))
    .map((x) => x.v);
}

/* ------------------------------------------------------------------ built-in views */

export interface BuiltInView {
  /** `builtin:<key>` */
  id: string;
  key: string;
  name: string;
  builtIn: true;
  shared: false;
  ownerEmpId: null;
  definition: SheetViewDefinition;
}

const FINANCE_YEAR: SheetViewRange = { preset: 'this_finance_year' };

function builtIn(key: string, name: string, definition: Omit<SheetViewDefinition, 'version' | 'columns' | 'filterModel'>): BuiltInView {
  return { id: `${BUILT_IN_VIEW_PREFIX}${key}`, key, name, builtIn: true, shared: false, ownerEmpId: null, definition: { version: 1, columns: {}, ...definition } };
}

/** The five built-in views (code constants, not rows). */
export const BUILT_IN_VIEWS: readonly BuiltInView[] = [
  builtIn('all-in-books', 'All lines in the books', {
    filters: { status: 'in_books', range: FINANCE_YEAR },
    sort: [{ colId: 'date', sort: 'desc' }],
    totals: { baseDebit: 'sum', baseCredit: 'sum' },
  }),
  builtIn('month-expenses-by-project', "This month's expenses by project", {
    filters: { status: 'in_books', range: { preset: 'this_month' }, group: 'expense' },
    sort: [{ colId: 'project', sort: 'asc' }],
    totals: { baseDebit: 'sum' },
  }),
  builtIn('waiting-approval', 'Waiting for approval', {
    filters: { status: 'pending_approval', range: FINANCE_YEAR },
    sort: [{ colId: 'date', sort: 'desc' }],
    totals: { baseDebit: 'sum', baseCredit: 'sum' },
  }),
  builtIn('usd-lines', 'USD lines', {
    filters: { status: 'in_books', range: FINANCE_YEAR, currency: 'USD' },
    sort: [{ colId: 'date', sort: 'desc' }],
    totals: { debit: 'sum', credit: 'sum' },
  }),
  builtIn('revenue-by-client', 'Revenue by client', {
    filters: { status: 'in_books', range: FINANCE_YEAR, group: 'income' },
    sort: [{ colId: 'client', sort: 'asc' }],
    totals: { baseCredit: 'sum' },
  }),
];

/** The built-in view with this id (`builtin:usd-lines`), or undefined. */
export function findBuiltInView(id: string): BuiltInView | undefined {
  return BUILT_IN_VIEWS.find((v) => v.id === id);
}

export function isBuiltInViewId(id: string): boolean {
  return id.startsWith(BUILT_IN_VIEW_PREFIX);
}
