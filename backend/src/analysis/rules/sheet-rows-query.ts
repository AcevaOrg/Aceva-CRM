/**
 * The request of the spreadsheet rows, turned into the filters the rules work with (Module 11, design 5.1). Pure: no Nest, no Prisma,
 * no database.
 *
 * The routes check the fields with the contract schemas (`sheetRowsQuerySchema`, `sheetExportQuerySchema`: the same rules the browser
 * uses) and hand the result here. This file adds what the contract leaves to the server: a range that ends before it starts is 400
 * `bad_range`, the lists become the `SheetRowFilters` of `sheet-rows-rules.ts`, and the search text is made safe for a `LIKE` search.
 */
import { sheetRangeProblem } from '@aceva/contracts';
import { SHEET_DEFAULT_PAGE_SIZE, type SheetRowFilters, type SheetStatusFilter } from './sheet-rows-rules';
import { sheetBadRequest } from './sheet-rule-error';

/** What the checked query holds. Every filter is optional; a missing list is "no filter". */
export interface SheetQueryFields {
  from?: string;
  to?: string;
  status?: SheetStatusFilter;
  account?: readonly string[];
  client?: readonly string[];
  project?: readonly string[];
  emp?: readonly string[];
  group?: SheetRowFilters['group'] | undefined;
  currency?: 'PKR' | 'USD' | undefined;
  q?: string;
  page?: number;
  pageSize?: number;
  sort?: SheetRowSort;
}

export type SheetRowSort = 'date_desc' | 'date_asc';

/** The filters of a request plus its sort. */
export interface SheetRowsRequest extends SheetRowFilters {
  sort: SheetRowSort;
}

/**
 * Makes `%`, `_` and the escape character itself ordinary letters in a `LIKE` pattern. Without this a person who searches for
 * "50%" or "a_b" would get every line that merely STARTS like that (PostgreSQL's `LIKE` and `ILIKE` read `%` as "anything" and `_`
 * as "any one character").
 */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * The filters of a checked query. 400 `bad_range` when `from` is after `to`. Ids are lower case, Emp-IDs as sent. Paging defaults to
 * page 1 of 1,000 lines; the export ignores both.
 */
export function filtersOfQuery(query: SheetQueryFields): SheetRowsRequest {
  if (sheetRangeProblem({ from: query.from, to: query.to }) !== null) throw sheetBadRequest('bad_range', 'The range ends before it starts');
  const lower = (list: readonly string[] | undefined): string[] => (list ?? []).map((v) => v.toLowerCase());
  return {
    from: query.from ?? null,
    to: query.to ?? null,
    status: query.status ?? 'in_books',
    accountIds: lower(query.account),
    clientIds: lower(query.client),
    projectIds: lower(query.project),
    empIds: [...(query.emp ?? [])],
    group: query.group ?? null,
    currency: query.currency ?? null,
    q: query.q === undefined || query.q.trim() === '' ? null : query.q.trim(),
    page: query.page ?? 1,
    pageSize: query.pageSize ?? SHEET_DEFAULT_PAGE_SIZE,
    sort: query.sort ?? 'date_desc',
  };
}

/** The filters with the search text made literal for `contains`/`ILIKE` (see `escapeLike`). */
export function withLiteralSearch(filters: SheetRowFilters): SheetRowFilters {
  return filters.q === null ? filters : { ...filters, q: escapeLike(filters.q) };
}

/** True when any filter other than the status and the range is set (the audit row says "filtered", never which filter). */
export function isFiltered(filters: SheetRowFilters): boolean {
  return (
    filters.accountIds.length > 0 ||
    filters.clientIds.length > 0 ||
    filters.projectIds.length > 0 ||
    filters.empIds.length > 0 ||
    filters.group !== null ||
    filters.currency !== null ||
    filters.q !== null
  );
}
