import { describe, expect, it } from 'vitest';
import { datePresets } from '../../common/finance-year';
import { SheetRuleError } from './sheet-rule-error';
import {
  BUILT_IN_VIEWS,
  BUILT_IN_VIEW_PREFIX,
  SHEET_AMOUNT_COLUMNS,
  SHEET_COLUMN_IDS,
  SHEET_RANGE_PRESETS,
  SHEET_TOTAL_FUNCTIONS,
  SHEET_VIEW_DEFINITION_MAX_BYTES,
  SHEET_VIEW_LIMIT,
  assertMayChangeView,
  assertMayReadView,
  assertViewLimit,
  assertViewNameFree,
  filterModelProblem,
  findBuiltInView,
  isBuiltInViewId,
  jsonbTextBytes,
  mayChangeView,
  mayReadView,
  normalizeViewName,
  orderViews,
  parseViewDefinition,
  resolveRangePreset,
  resolveViewRange,
  sheetViewDefinitionSchema,
  viewNameKey,
  type SheetViewDefinition,
  type ViewOwnership,
} from './sheet-view-rules';

function thrown(fn: () => unknown): SheetRuleError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SheetRuleError);
    return error as SheetRuleError;
  }
  throw new Error('expected an error');
}

const ID1 = '3f2b8c1e-5d4a-4e9b-8a7c-1d2e3f4a5b6c';
const ID2 = '4a2b8c1e-5d4a-4e9b-8a7c-1d2e3f4a5b6d';

/** A full definition that uses every part of the schema. */
function fullDefinition(): Record<string, unknown> {
  return {
    version: 1,
    filters: { status: 'in_books', range: { preset: 'this_month' }, account: [ID1, ID2], group: 'expense', client: [ID1], project: [ID2], emp: ['ACV-0010'], currency: 'PKR', q: 'internet' },
    filterModel: { description: { filterType: 'text', type: 'contains', filter: 'ads' }, baseDebit: { filterType: 'number', operator: 'AND', conditions: [{ type: 'greaterThan', filter: 100 }, { type: 'lessThan', filter: 9000 }] } },
    sort: [
      { colId: 'project', sort: 'asc' },
      { colId: 'date', sort: 'desc' },
    ],
    columns: { date: { width: 120, pinned: 'left' }, description: { width: 400 }, lock: { pinned: 'left', hidden: false }, currency: { hidden: true } },
    columnOrder: ['lock', 'date', 'entryNumber', 'account', 'description'],
    totals: { baseDebit: 'sum', baseCredit: 'avg', debit: 'min', credit: 'max', description: 'count', status: 'count' },
  };
}

/* ------------------------------------------------------------------ the definition schema */

describe('sheetViewDefinitionSchema: what is accepted', () => {
  it('a full definition is accepted and comes back as it was sent', () => {
    const parsed = parseViewDefinition(fullDefinition());
    expect(parsed).toEqual(fullDefinition());
  });

  it('a minimal definition is accepted and gets its defaults (the books of this finance year, no sort, no columns, no totals)', () => {
    const parsed = parseViewDefinition({ version: 1 });
    expect(parsed).toEqual({ version: 1, filters: { status: 'in_books', range: { preset: 'this_finance_year' } }, sort: [], columns: {}, totals: {} });
  });

  it('a fixed range is accepted: { from, to }', () => {
    const parsed = parseViewDefinition({ version: 1, filters: { range: { from: '2026-11-01', to: '2026-11-30' } } });
    expect(parsed.filters.range).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(parsed.filters.status).toBe('in_books');
  });

  it('every preset, status, group, currency, column and totals function is a valid value', () => {
    for (const preset of SHEET_RANGE_PRESETS) expect(parseViewDefinition({ version: 1, filters: { range: { preset } } }).filters.range).toEqual({ preset });
    for (const status of ['in_books', 'all', 'draft', 'pending_approval', 'posted', 'rejected', 'reversed']) expect(parseViewDefinition({ version: 1, filters: { status } }).filters.status).toBe(status);
    for (const group of ['asset', 'liability', 'equity', 'income', 'expense']) expect(parseViewDefinition({ version: 1, filters: { group } }).filters.group).toBe(group);
    for (const currency of ['PKR', 'USD']) expect(parseViewDefinition({ version: 1, filters: { currency } }).filters.currency).toBe(currency);
    for (const col of SHEET_COLUMN_IDS) expect(parseViewDefinition({ version: 1, columns: { [col]: { width: 100 } } }).columns[col]).toEqual({ width: 100 });
    for (const fn of SHEET_TOTAL_FUNCTIONS) expect(parseViewDefinition({ version: 1, totals: { debit: fn } }).totals.debit).toBe(fn);
  });

  it('the columns of design 4.7 are exactly these fourteen', () => {
    expect([...SHEET_COLUMN_IDS]).toEqual(['lock', 'date', 'entryNumber', 'account', 'description', 'client', 'project', 'employee', 'debit', 'credit', 'baseDebit', 'baseCredit', 'currency', 'status']);
    expect([...SHEET_AMOUNT_COLUMNS]).toEqual(['debit', 'credit', 'baseDebit', 'baseCredit']);
  });

  it('three sorts are allowed, widths 40 and 800 are the edges', () => {
    const three = parseViewDefinition({ version: 1, sort: [{ colId: 'date', sort: 'asc' }, { colId: 'account', sort: 'asc' }, { colId: 'project', sort: 'desc' }] });
    expect(three.sort).toHaveLength(3);
    expect(parseViewDefinition({ version: 1, columns: { date: { width: 40 }, account: { width: 800 } } }).columns).toEqual({ date: { width: 40 }, account: { width: 800 } });
  });

  it('a "no grid filter" sent as null is stored as absent', () => {
    const parsed = parseViewDefinition({ ...fullDefinition(), filterModel: null });
    expect('filterModel' in parsed).toBe(false);
  });

  it('id lists lose their repeats and their case, Emp-IDs lose their repeats', () => {
    const parsed = parseViewDefinition({ version: 1, filters: { account: [ID1.toUpperCase(), ID1, ID2], emp: ['ACV-0010', 'ACV-0010'] } });
    expect(parsed.filters.account).toEqual([ID1, ID2]);
    expect(parsed.filters.emp).toEqual(['ACV-0010']);
  });

  it('unicode in the search text is kept', () => {
    expect(parseViewDefinition({ version: 1, filters: { q: '  café 日本語 😀  ' } }).filters.q).toBe('café 日本語 😀');
  });
});

describe('sheetViewDefinitionSchema: what is refused', () => {
  const refused = (raw: unknown) => thrown(() => parseViewDefinition(raw));

  it('an unknown key anywhere is refused (strict), with 400 invalid_view and the path', () => {
    const top = refused({ ...fullDefinition(), balance: '10.00' });
    expect(top.status).toBe(400);
    expect(top.code).toBe('invalid_view');
    expect(JSON.stringify(top.extra.issues)).toContain('balance');
    expect(refused({ version: 1, filters: { account: [ID1], amount: '5' } }).code).toBe('invalid_view');
    expect(refused({ version: 1, columns: { date: { width: 100, color: 'red' } } }).code).toBe('invalid_view');
    expect(refused({ version: 1, sort: [{ colId: 'date', sort: 'asc', nulls: 'last' }] }).code).toBe('invalid_view');
    expect(refused({ version: 1, filters: { range: { preset: 'this_month', from: '2026-11-01' } } }).code).toBe('invalid_view');
  });

  it('the version must be 1', () => {
    expect(refused({}).code).toBe('invalid_view');
    expect(refused({ version: 2 }).code).toBe('invalid_view');
    expect(refused({ version: '1' }).code).toBe('invalid_view');
  });

  it('a fourth sort is refused', () => {
    const four = [{ colId: 'date', sort: 'asc' }, { colId: 'account', sort: 'asc' }, { colId: 'project', sort: 'asc' }, { colId: 'client', sort: 'asc' }];
    expect(refused({ version: 1, sort: four }).code).toBe('invalid_view');
  });

  it('the same column sorted twice is refused', () => {
    expect(refused({ version: 1, sort: [{ colId: 'date', sort: 'asc' }, { colId: 'date', sort: 'desc' }] }).code).toBe('invalid_view');
  });

  it('a column width of 20 or 39 or 801 is refused', () => {
    for (const width of [20, 39, 801, 5000, -100, 0, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(refused({ version: 1, columns: { date: { width } } }).code).toBe('invalid_view');
    }
    expect(refused({ version: 1, columns: { date: { width: '120' } } }).code).toBe('invalid_view');
  });

  it('a column id outside the list is refused (in columns, sort, order and totals)', () => {
    expect(refused({ version: 1, columns: { notes: { width: 100 } } }).code).toBe('invalid_view');
    expect(refused({ version: 1, sort: [{ colId: 'notes', sort: 'asc' }] }).code).toBe('invalid_view');
    expect(refused({ version: 1, columnOrder: ['date', 'notes'] }).code).toBe('invalid_view');
    expect(refused({ version: 1, totals: { notes: 'count' } }).code).toBe('invalid_view');
  });

  it('a column listed twice in the order is refused', () => {
    expect(refused({ version: 1, columnOrder: ['date', 'date'] }).code).toBe('invalid_view');
  });

  it('pinned is left or right, nothing else', () => {
    expect(refused({ version: 1, columns: { date: { pinned: 'top' } } }).code).toBe('invalid_view');
    expect(refused({ version: 1, columns: { date: { pinned: null } } }).code).toBe('invalid_view');
  });

  it('a sum, avg, min or max on a text column is refused: only count is allowed there', () => {
    for (const col of ['description', 'account', 'client', 'project', 'employee', 'date', 'entryNumber', 'currency', 'status', 'lock']) {
      for (const fn of ['sum', 'avg', 'min', 'max']) {
        const error = refused({ version: 1, totals: { [col]: fn } });
        expect(error.code).toBe('invalid_view');
        expect(JSON.stringify(error.extra.issues)).toContain(`The column \\"${col}\\" accepts only count`);
      }
      expect(parseViewDefinition({ version: 1, totals: { [col]: 'count' } }).totals).toEqual({ [col]: 'count' });
    }
    expect(refused({ version: 1, totals: { debit: 'median' } }).code).toBe('invalid_view');
  });

  it('a wrong status, group, currency or preset is refused', () => {
    expect(refused({ version: 1, filters: { status: 'deleted' } }).code).toBe('invalid_view');
    expect(refused({ version: 1, filters: { group: 'revenue' } }).code).toBe('invalid_view');
    expect(refused({ version: 1, filters: { currency: 'EUR' } }).code).toBe('invalid_view');
    expect(refused({ version: 1, filters: { range: { preset: 'forever' } } }).code).toBe('invalid_view');
  });

  it('a fixed range must be real days, from before to', () => {
    expect(refused({ version: 1, filters: { range: { from: '2026-02-30', to: '2026-03-01' } } }).code).toBe('invalid_view');
    expect(refused({ version: 1, filters: { range: { from: '2026-11-30', to: '2026-11-01' } } }).code).toBe('invalid_view');
    expect(refused({ version: 1, filters: { range: { from: '2026-11-01' } } }).code).toBe('invalid_view');
    expect(parseViewDefinition({ version: 1, filters: { range: { from: '2026-11-19', to: '2026-11-19' } } }).filters.range).toEqual({ from: '2026-11-19', to: '2026-11-19' });
  });

  it('ids that are not ids and Emp-IDs that are not Emp-IDs are refused; lists are capped at 50', () => {
    expect(refused({ version: 1, filters: { account: ['abc'] } }).code).toBe('invalid_view');
    expect(refused({ version: 1, filters: { client: ['1; DROP TABLE x'] } }).code).toBe('invalid_view');
    expect(refused({ version: 1, filters: { emp: ['ACV-1'] } }).code).toBe('invalid_view');
    const fifty = Array.from({ length: 50 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
    expect(parseViewDefinition({ version: 1, filters: { account: fifty } }).filters.account).toHaveLength(50);
    expect(refused({ version: 1, filters: { account: [...fifty, ID1] } }).code).toBe('invalid_view');
  });

  it('the search text is 1 to 100 characters with no control character', () => {
    expect(refused({ version: 1, filters: { q: 'a'.repeat(101) } }).code).toBe('invalid_view');
    expect(refused({ version: 1, filters: { q: '   ' } }).code).toBe('invalid_view');
    expect(refused({ version: 1, filters: { q: 'a\u0000b' } }).code).toBe('invalid_view');
    expect(refused({ version: 1, filters: { q: 'a\nb' } }).code).toBe('invalid_view');
  });

  it('not an object at all: null, a list, a string, a number', () => {
    for (const raw of [null, undefined, [], 'view', 5, true]) expect(refused(raw).code).toBe('invalid_view');
  });

  it('a __proto__ or constructor key cannot be smuggled in (columns, totals, the whole definition)', () => {
    const evil = JSON.parse('{"version":1,"__proto__":{"admin":true}}');
    expect(refused(evil).code).toBe('invalid_view'); // an unknown key, refused like any other
    expect(refused(JSON.parse('{"version":1,"totals":{"constructor":"count"}}')).code).toBe('invalid_view');
    expect(refused(JSON.parse('{"version":1,"columns":{"prototype":{"width":100}}}')).code).toBe('invalid_view');
    // the schema itself drops a __proto__ key of a record without ever writing it: nothing is stored and nothing is polluted
    const parsed = parseViewDefinition(JSON.parse('{"version":1,"columns":{"__proto__":{"width":100,"admin":true}},"totals":{"__proto__":"sum"}}'));
    expect(Object.getOwnPropertyNames(parsed.columns)).toEqual([]);
    expect(Object.getOwnPropertyNames(parsed.totals)).toEqual([]);
    expect(Object.getPrototypeOf(parsed.columns)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).admin).toBeUndefined();
    expect(({} as Record<string, unknown>).width).toBeUndefined();
  });

  it('the answer lists every problem with its path and plain words', () => {
    const error = refused({ version: 1, sort: [{ colId: 'notes', sort: 'asc' }], totals: { description: 'sum' }, columns: { date: { width: 5 } } });
    const issues = error.extra.issues as Array<{ path: string; message: string }>;
    const paths = issues.map((i) => i.path);
    expect(paths).toContain('sort.0.colId');
    expect(paths).toContain('columns.date.width');
    for (const i of issues) {
      expect(typeof i.path).toBe('string');
      expect(typeof i.message).toBe('string');
      expect(i.message.length).toBeGreaterThan(0);
    }
  });

  it('a column id that is not a column is named in the words ("Unknown column")', () => {
    const error = refused({ version: 1, columns: { notes: { width: 100 } } });
    expect(error.extra.issues).toEqual([{ path: 'columns.notes', message: 'Unknown column "notes"' }]);
    expect(refused({ version: 1, totals: { notes: 'count' } }).extra.issues).toEqual([{ path: 'totals.notes', message: 'Unknown column "notes"' }]);
    expect(refused({ version: 1, balance: 5 }).extra.issues).toEqual([{ path: 'balance', message: 'Unknown key "balance"' }]);
  });

  it('an Emp-ID has 4 to 9 digits (a stored view must stay small)', () => {
    expect(parseViewDefinition({ version: 1, filters: { emp: ['ACV-0010', 'ACV-123456789'] } }).filters.emp).toEqual(['ACV-0010', 'ACV-123456789']);
    expect(refused({ version: 1, filters: { emp: [`ACV-${'1'.repeat(200)}`] } }).code).toBe('invalid_view');
  });
});

/* ------------------------------------------------------------------ the grid filter model */

describe('filterModelProblem: the grid\'s own filter (at most 8 KB and 4 levels)', () => {
  it('an ordinary AG Grid model is fine, an empty one too', () => {
    expect(filterModelProblem({})).toBeNull();
    expect(filterModelProblem({ date: { filterType: 'date', type: 'inRange', dateFrom: '2026-11-01', dateTo: '2026-11-30' } })).toBeNull();
    expect(filterModelProblem({ debit: { filterType: 'number', operator: 'OR', conditions: [{ type: 'equals', filter: 5 }, { type: 'blank' }] } })).toBeNull();
  });

  it('four levels are allowed, five are not', () => {
    expect(filterModelProblem({ a: { b: { c: { d: 1 } } } })).toBeNull();
    expect(filterModelProblem({ a: { b: { c: { d: { e: 1 } } } } })).toBe('The grid filter is nested more than 4 levels');
    expect(filterModelProblem({ a: [[[[1]]]] })).toBe('The grid filter is nested more than 4 levels');
    expect(filterModelProblem({ a: [[[1]]] })).toBeNull();
  });

  it('a cyclic object is refused, not followed forever', () => {
    const cyclic: Record<string, unknown> = { a: {} };
    (cyclic.a as Record<string, unknown>).back = cyclic;
    expect(filterModelProblem(cyclic)).toBe('The grid filter is nested more than 4 levels');
  });

  it('8 KB is the limit', () => {
    expect(filterModelProblem({ text: 'x'.repeat(8000) })).toBeNull();
    expect(filterModelProblem({ text: 'x'.repeat(8200) })).toBe('The grid filter is more than 8 KB');
    expect(filterModelProblem({ text: 'é'.repeat(4100) })).toBe('The grid filter is more than 8 KB'); // 2 bytes each
  });

  it('only an object: not null, a list, a string, a number', () => {
    for (const v of [null, undefined, [], [1], 'x', 5, true]) expect(filterModelProblem(v)).toBe('The grid filter must be an object');
  });

  it('only JSON values: no function, no undefined-as-value, no NaN, no Infinity, no class instance', () => {
    expect(filterModelProblem({ a: () => 1 })).toBe('The grid filter holds a value that is not JSON');
    expect(filterModelProblem({ a: Number.NaN })).toBe('The grid filter holds a number that is not finite');
    expect(filterModelProblem({ a: Number.POSITIVE_INFINITY })).toBe('The grid filter holds a number that is not finite');
    expect(filterModelProblem({ a: new Date() })).toBe('The grid filter holds a value that is not plain JSON');
    expect(filterModelProblem({ a: 10n })).toBe('The grid filter holds a value that is not JSON');
    expect(filterModelProblem({ a: Symbol('x') })).toBe('The grid filter holds a value that is not JSON');
  });

  it('no NUL character in a value or a key (jsonb cannot store one)', () => {
    expect(filterModelProblem({ a: 'x\u0000y' })).toBe('The grid filter cannot hold a NUL character');
    expect(filterModelProblem({ 'a\u0000': 1 })).toBe('The grid filter cannot hold a NUL character');
    expect(filterModelProblem({ a: ['ok', { b: 'bad\u0000' }] })).toBe('The grid filter cannot hold a NUL character');
  });

  it('keys that reach an object\'s prototype are refused', () => {
    expect(filterModelProblem(JSON.parse('{"__proto__":{"x":1}}'))).toBe('The grid filter cannot use the key "__proto__"');
    expect(filterModelProblem({ a: { constructor: 1 } })).toBe('The grid filter cannot use the key "constructor"');
    expect(filterModelProblem({ prototype: 1 })).toBe('The grid filter cannot use the key "prototype"');
  });

  it('unicode text is kept', () => {
    expect(filterModelProblem({ description: { filter: 'اردو 日本語 😀 café' } })).toBeNull();
  });

  it('a definition with a bad grid filter is refused with the words of the problem', () => {
    const error = thrown(() => parseViewDefinition({ version: 1, filterModel: { a: { b: { c: { d: { e: 1 } } } } } }));
    expect(error.code).toBe('invalid_view');
    expect(JSON.stringify(error.extra.issues)).toContain('nested more than 4 levels');
  });
});

/* ------------------------------------------------------------------ size */

describe('jsonbTextBytes and the 16,384 byte limit', () => {
  it('counts the text Postgres prints for jsonb: a space after every colon and comma', () => {
    expect(jsonbTextBytes({})).toBe(2);
    expect(jsonbTextBytes([])).toBe(2);
    expect(jsonbTextBytes({ a: 1 })).toBe('{"a": 1}'.length);
    expect(jsonbTextBytes({ a: 1, b: [1, 2] })).toBe('{"a": 1, "b": [1, 2]}'.length);
    expect(jsonbTextBytes(null)).toBe(4);
    expect(jsonbTextBytes('é')).toBe(4); // "é" is 2 quotes + 2 bytes
    expect(jsonbTextBytes({ a: undefined, b: 1 })).toBe('{"b": 1}'.length);
  });

  it('review fix F5: a number is counted as the exact digits the database prints (no exponent), so 1e300 is 301 characters, not 6', () => {
    expect(jsonbTextBytes(1e300)).toBe(301);
    expect(jsonbTextBytes({ a: 1e300 })).toBe('{"a": '.length + 301 + 1);
    expect(jsonbTextBytes(-1e300)).toBe(302);
    expect(jsonbTextBytes(1e21)).toBe(22);
    expect(jsonbTextBytes(1e-7)).toBe('0.0000001'.length);
    expect(jsonbTextBytes([0.1, -5, 123456789.5, 0])).toBe('[0.1, -5, 123456789.5, 0]'.length);
    expect(jsonbTextBytes(Number.NaN)).toBe(4); // a number that is not finite never reaches the database; it counts as null
  });

  it('review fix F5: a definition made of huge numbers is refused with a 400 whatever way it is built (it can never reach the database check)', () => {
    const rows = (n: number, value: number) => ({ filterModel: { debit: { filterType: 'number', values: Array.from({ length: n }, () => value) } } });
    // 20 x 1e300 is about 6 KB: under the grid filter limit, so it is accepted, and its size counts 301 characters per number
    const ok = parseViewDefinition({ version: 1, ...rows(20, 1e300) });
    expect(jsonbTextBytes(ok)).toBeGreaterThan(20 * 301);
    expect(jsonbTextBytes(ok)).toBeLessThanOrEqual(SHEET_VIEW_DEFINITION_MAX_BYTES);
    // 60 x 1e300 is 18,000 characters: refused (400), not accepted and then broken by the database (500)
    expect(thrown(() => parseViewDefinition({ version: 1, ...rows(60, 1e300) })).status).toBe(400);
    expect(thrown(() => parseViewDefinition({ version: 1, ...rows(60, 1e-300) })).status).toBe(400);
  });

  it('it is longer than JSON.stringify, which is why the limit is checked on this text', () => {
    const def = parseViewDefinition(fullDefinition());
    expect(jsonbTextBytes(def)).toBeGreaterThan(JSON.stringify(def).length);
  });

  it('a definition under the limit is accepted, one over it is 400 view_too_large', () => {
    // Full id lists (3 x 50 ids and 50 Emp-IDs) and a dense grid filter: many short keys, so the jsonb text (a space after every
    // colon and comma) is about a quarter longer than the 8 KB JSON the grid filter rule measures.
    const ids = (n: number, k: number) => Array.from({ length: n }, (_, i) => `${String(k).padStart(8, '0')}-0000-4000-8000-${String(i).padStart(12, '0')}`);
    const dense = (keys: number) => Object.fromEntries(Array.from({ length: keys }, (_, i): [string, number] => [i.toString(36).padStart(3, '0'), 1]));
    const heavy = (keys: number) => ({
      version: 1,
      filters: { status: 'all', range: { preset: 'this_month' }, account: ids(50, 1), client: ids(50, 2), project: ids(50, 3), emp: Array.from({ length: 50 }, (_, i) => `ACV-${String(100_000_000 + i)}`), q: 'q'.repeat(100) },
      filterModel: dense(keys),
    });

    expect(filterModelProblem(dense(1000))).toBeNull(); // the grid filter rule alone does not refuse it ...
    expect(JSON.stringify(dense(1000)).length).toBeLessThanOrEqual(8192);

    const small = parseViewDefinition(heavy(500));
    expect(jsonbTextBytes(small)).toBeLessThanOrEqual(SHEET_VIEW_DEFINITION_MAX_BYTES);
    expect(jsonbTextBytes(small)).toBeGreaterThan(10_000);

    const tooBig = thrown(() => parseViewDefinition(heavy(1000))); // ... the size of the whole definition does
    expect(tooBig.status).toBe(400);
    expect(tooBig.code).toBe('view_too_large');
    expect(tooBig.message).toMatch(/^The view is too large \(\d+ bytes; at most 16384\)$/);
  });
});

/* ------------------------------------------------------------------ relative ranges */

describe('resolveRangePreset: relative ranges use the one date helper (datePresets)', () => {
  const TODAY = '2026-11-19';

  it('each preset gives the days of datePresets, finance year starting July', () => {
    const p = datePresets(TODAY, 7);
    expect(resolveRangePreset('this_month', TODAY, 7)).toEqual(p.thisMonth);
    expect(resolveRangePreset('last_month', TODAY, 7)).toEqual(p.lastMonth);
    expect(resolveRangePreset('this_quarter', TODAY, 7)).toEqual(p.thisQuarter);
    expect(resolveRangePreset('this_finance_year', TODAY, 7)).toEqual(p.financeYearToDate);
    expect(resolveRangePreset('last_12_months', TODAY, 7)).toEqual(p.last12Months);
  });

  it('the days themselves (19 Nov 2026, finance year from July)', () => {
    expect(resolveRangePreset('this_month', TODAY, 7)).toEqual({ from: '2026-11-01', to: '2026-11-19' });
    expect(resolveRangePreset('last_month', TODAY, 7)).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(resolveRangePreset('this_quarter', TODAY, 7)).toEqual({ from: '2026-10-01', to: '2026-11-19' });
    expect(resolveRangePreset('this_finance_year', TODAY, 7)).toEqual({ from: '2026-07-01', to: '2026-11-19' });
    expect(resolveRangePreset('last_12_months', TODAY, 7)).toEqual({ from: '2025-12-01', to: '2026-11-19' });
  });

  it('a finance year starting in January is the calendar year', () => {
    expect(resolveRangePreset('this_finance_year', TODAY, 1)).toEqual({ from: '2026-01-01', to: '2026-11-19' });
    expect(resolveRangePreset('this_quarter', TODAY, 1)).toEqual({ from: '2026-10-01', to: '2026-11-19' });
  });

  it('a saved view does not go stale: the same preset opened a month later gives the new days', () => {
    expect(resolveRangePreset('this_month', '2026-12-05', 7)).toEqual({ from: '2026-12-01', to: '2026-12-05' });
    expect(resolveRangePreset('last_month', '2027-01-03', 7)).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('the answer is a copy: changing it does not change the next answer', () => {
    const a = resolveRangePreset('this_month', TODAY, 7);
    a.from = 'x';
    expect(resolveRangePreset('this_month', TODAY, 7).from).toBe('2026-11-01');
  });

  it('a bad day or start month is a RangeError (a programming mistake, not a request error)', () => {
    expect(() => resolveRangePreset('this_month', '2026-02-30', 7)).toThrow(RangeError);
    expect(() => resolveRangePreset('this_month', TODAY, 13)).toThrow(RangeError);
  });

  it('resolveViewRange: a preset is resolved, a fixed range is returned as it is', () => {
    expect(resolveViewRange({ preset: 'this_month' }, TODAY, 7)).toEqual({ from: '2026-11-01', to: '2026-11-19' });
    expect(resolveViewRange({ from: '2026-01-01', to: '2026-03-31' }, TODAY, 7)).toEqual({ from: '2026-01-01', to: '2026-03-31' });
  });
});

/* ------------------------------------------------------------------ names */

describe('normalizeViewName: 3 to 80 characters', () => {
  it('trims, squeezes white space and keeps the rest', () => {
    expect(normalizeViewName('  November   expenses \t by project ')).toBe('November expenses by project');
    expect(normalizeViewName('Ads: Harbor (Q4)')).toBe('Ads: Harbor (Q4)');
    expect(normalizeViewName('Rapport mensuel de café')).toBe('Rapport mensuel de café');
  });

  it('3 and 80 characters are the edges (counted as characters, an emoji is one)', () => {
    expect(normalizeViewName('abc')).toBe('abc');
    expect(normalizeViewName('a'.repeat(80))).toHaveLength(80);
    expect([...normalizeViewName('😀'.repeat(80))]).toHaveLength(80);
    for (const bad of ['', '  ', 'ab', ' ab ', 'a'.repeat(81), '😀'.repeat(81), '😀😀']) {
      const error = thrown(() => normalizeViewName(bad));
      expect(error.status).toBe(400);
      expect(error.code).toBe('invalid_name');
      expect(error.message).toBe('The name of a view is 3 to 80 characters');
    }
  });

  it('a name that is not text is refused', () => {
    for (const bad of [undefined, null, 5, ['abc'], { name: 'abc' }]) expect(thrown(() => normalizeViewName(bad)).code).toBe('invalid_name');
  });

  it('control, zero-width and text-direction characters are refused', () => {
    for (const bad of ['abc\u0000', 'ab\u0007c', 'abc\u200Bdef', 'abc\u202Edef', 'abc\u2066def', '\uFEFFabc', 'abc\u0085def', 'abc\u007fdef']) {
      expect(thrown(() => normalizeViewName(bad)).code).toBe('invalid_name');
    }
  });

  it('a name that looks like markup or a formula is only text (it is shown escaped; there is no export of names)', () => {
    expect(normalizeViewName('<script>alert(1)</script>')).toBe('<script>alert(1)</script>');
    expect(normalizeViewName('=SUM(A1:A9)')).toBe('=SUM(A1:A9)');
  });

  it('viewNameKey compares without case and without extra spaces', () => {
    expect(viewNameKey('  November   Expenses ')).toBe('november expenses');
    expect(viewNameKey('CAFÉ')).toBe('café');
  });
});

describe('assertViewNameFree: a person\'s two views never share a name', () => {
  it('a free name is returned as it will be stored', () => {
    expect(assertViewNameFree('  My   view  ', ['Other view'])).toBe('My view');
    expect(assertViewNameFree('My view', [])).toBe('My view');
  });

  it('the same name, without case or extra spaces, is 409 view_name_taken', () => {
    for (const name of ['My view', 'my VIEW', '  My    view ']) {
      const error = thrown(() => assertViewNameFree(name, ['Other', 'My view']));
      expect(error.status).toBe(409);
      expect(error.code).toBe('view_name_taken');
      expect(error.message).toBe(`You already have a view named "${normalizeViewName(name)}"`);
    }
  });

  it('a built-in name is taken too', () => {
    expect(thrown(() => assertViewNameFree('all lines in the books', [])).code).toBe('view_name_taken');
    expect(thrown(() => assertViewNameFree("This month's expenses by project", [])).code).toBe('view_name_taken');
  });

  it('a bad name is the name rule first (400), then the clash (409)', () => {
    expect(thrown(() => assertViewNameFree('ab', ['ab'])).code).toBe('invalid_name');
  });

  it('works on any iterable (a Set)', () => {
    expect(thrown(() => assertViewNameFree('Mine', new Set(['mine']))).code).toBe('view_name_taken');
  });
});

describe('assertViewLimit: 50 views per person', () => {
  it('49 views may save one more, 50 may not (409 view_limit)', () => {
    expect(SHEET_VIEW_LIMIT).toBe(50);
    expect(() => assertViewLimit(0)).not.toThrow();
    expect(() => assertViewLimit(49)).not.toThrow();
    const error = thrown(() => assertViewLimit(50));
    expect(error.status).toBe(409);
    expect(error.code).toBe('view_limit');
    expect(error.message).toBe('You can keep at most 50 saved views. Delete one first');
    expect(thrown(() => assertViewLimit(500)).code).toBe('view_limit');
  });
});

/* ------------------------------------------------------------------ who may do what */

describe('private, shared and built-in views', () => {
  const mine: ViewOwnership = { shared: false, ownerEmpId: 'ACV-0010' };
  const mineShared: ViewOwnership = { shared: true, ownerEmpId: 'ACV-0010' };
  const builtIn: ViewOwnership = { builtIn: true, shared: false, ownerEmpId: null };

  it('my own view, private or shared, is readable and changeable by me', () => {
    for (const v of [mine, mineShared]) {
      expect(mayReadView(v, 'ACV-0010')).toBe(true);
      expect(mayChangeView(v, 'ACV-0010')).toBe(true);
      expect(() => assertMayReadView(v, 'ACV-0010')).not.toThrow();
      expect(() => assertMayChangeView(v, 'ACV-0010')).not.toThrow();
    }
  });

  it('a private view of someone else answers 404 (its existence is not revealed), to read and to change', () => {
    expect(mayReadView(mine, 'ACV-0003')).toBe(false);
    expect(mayChangeView(mine, 'ACV-0003')).toBe(false);
    for (const fn of [assertMayReadView, assertMayChangeView]) {
      const error = thrown(() => fn(mine, 'ACV-0003'));
      expect(error.status).toBe(404);
      expect(error.code).toBe('not_found');
    }
  });

  it('a shared view of someone else is readable by every holder but changed only by its owner: 403 not_owner', () => {
    expect(mayReadView(mineShared, 'ACV-0003')).toBe(true);
    expect(mayChangeView(mineShared, 'ACV-0003')).toBe(false);
    expect(() => assertMayReadView(mineShared, 'ACV-0003')).not.toThrow();
    const error = thrown(() => assertMayChangeView(mineShared, 'ACV-0003'));
    expect(error.status).toBe(403);
    expect(error.code).toBe('not_owner');
    expect(error.message).toBe('Only the person who saved this view can change it. Save a copy instead');
  });

  it('the Owner of the company has no special right over a view someone else saved', () => {
    expect(mayChangeView(mineShared, 'ACV-0001')).toBe(false);
    expect(mayReadView(mine, 'ACV-0001')).toBe(false);
  });

  it('a built-in view is readable by everyone and never changed: 409 built_in', () => {
    expect(mayReadView(builtIn, 'ACV-0003')).toBe(true);
    expect(mayChangeView(builtIn, 'ACV-0003')).toBe(false);
    const error = thrown(() => assertMayChangeView(builtIn, 'ACV-0003'));
    expect(error.status).toBe(409);
    expect(error.code).toBe('built_in');
  });

  it('a view with no owner that is not built-in is nobody\'s to change', () => {
    expect(mayChangeView({ shared: true, ownerEmpId: null }, 'ACV-0010')).toBe(false);
    expect(mayReadView({ shared: false, ownerEmpId: null }, 'ACV-0010')).toBe(false);
  });
});

describe('orderViews: built-in first, then mine, then the views others shared', () => {
  const view = (name: string, ownerEmpId: string | null, builtInView = false) => ({ name, ownerEmpId, shared: !builtInView, builtIn: builtInView });
  it('puts the three groups in order, each by name without case, built-ins in their own order', () => {
    const views = [
      view('zeta from Samad', 'ACV-0011'),
      view('beta mine', 'ACV-0010'),
      view('Second built-in', null, true),
      view('Alpha from Usman', 'ACV-0002'),
      view('Alpha mine', 'ACV-0010'),
      view('First built-in', null, true),
    ];
    // the built-ins keep the order they came in (they are already in the order of the constant)
    expect(orderViews(views, 'ACV-0010').map((v) => v.name)).toEqual(['Second built-in', 'First built-in', 'Alpha mine', 'beta mine', 'Alpha from Usman', 'zeta from Samad']);
  });

  it('an empty list stays empty and the input is not changed', () => {
    expect(orderViews([], 'ACV-0010')).toEqual([]);
    const input = [view('b', 'ACV-0010'), view('a', 'ACV-0010')];
    orderViews(input, 'ACV-0010');
    expect(input.map((v) => v.name)).toEqual(['b', 'a']);
  });
});

/* ------------------------------------------------------------------ built-in views */

describe('the built-in views (design 4.7: code constants, not rows)', () => {
  it('there are five, with the names of the design and ids builtin:<key>', () => {
    expect(BUILT_IN_VIEWS.map((v) => v.name)).toEqual([
      'All lines in the books',
      "This month's expenses by project",
      'Waiting for approval',
      'USD lines',
      'Revenue by client',
    ]);
    expect(BUILT_IN_VIEWS.map((v) => v.id)).toEqual([
      'builtin:all-in-books',
      'builtin:month-expenses-by-project',
      'builtin:waiting-approval',
      'builtin:usd-lines',
      'builtin:revenue-by-client',
    ]);
    for (const v of BUILT_IN_VIEWS) {
      expect(v.id.startsWith(BUILT_IN_VIEW_PREFIX)).toBe(true);
      expect(v.builtIn).toBe(true);
      expect(v.ownerEmpId).toBeNull();
    }
  });

  it('every built-in definition passes the schema unchanged', () => {
    for (const v of BUILT_IN_VIEWS) {
      expect(parseViewDefinition(v.definition)).toEqual(v.definition);
      expect(sheetViewDefinitionSchema.safeParse(v.definition).success).toBe(true);
    }
  });

  it('what each one filters, as the design says', () => {
    const by = (key: string) => (BUILT_IN_VIEWS.find((v) => v.key === key)?.definition as SheetViewDefinition).filters;
    expect(by('all-in-books')).toEqual({ status: 'in_books', range: { preset: 'this_finance_year' } });
    expect(by('month-expenses-by-project')).toEqual({ status: 'in_books', range: { preset: 'this_month' }, group: 'expense' });
    expect(by('waiting-approval')).toEqual({ status: 'pending_approval', range: { preset: 'this_finance_year' } });
    expect(by('usd-lines')).toEqual({ status: 'in_books', range: { preset: 'this_finance_year' }, currency: 'USD' });
    expect(by('revenue-by-client')).toEqual({ status: 'in_books', range: { preset: 'this_finance_year' }, group: 'income' });
  });

  it('the expenses view is sorted by project and the revenue view by client', () => {
    expect(findBuiltInView('builtin:month-expenses-by-project')?.definition.sort).toEqual([{ colId: 'project', sort: 'asc' }]);
    expect(findBuiltInView('builtin:revenue-by-client')?.definition.sort).toEqual([{ colId: 'client', sort: 'asc' }]);
  });

  it('they hold no names, no amounts and no ids: only settings (sharing a view shares no figures)', () => {
    for (const v of BUILT_IN_VIEWS) {
      const text = JSON.stringify(v.definition);
      expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
      expect(text).not.toMatch(/\d{3,}/);
    }
  });

  it('they are relative: every range is a preset, so none goes stale', () => {
    for (const v of BUILT_IN_VIEWS) expect('preset' in v.definition.filters.range).toBe(true);
  });

  it('findBuiltInView and isBuiltInViewId', () => {
    expect(findBuiltInView('builtin:usd-lines')?.name).toBe('USD lines');
    expect(findBuiltInView('builtin:nope')).toBeUndefined();
    expect(findBuiltInView(ID1)).toBeUndefined();
    expect(isBuiltInViewId('builtin:usd-lines')).toBe(true);
    expect(isBuiltInViewId(ID1)).toBe(false);
    expect(isBuiltInViewId('')).toBe(false);
  });

  it('the built-in names are all valid names and their definitions are small', () => {
    for (const v of BUILT_IN_VIEWS) {
      expect(normalizeViewName(v.name)).toBe(v.name);
      expect(jsonbTextBytes(v.definition)).toBeLessThan(1000);
    }
  });
});
