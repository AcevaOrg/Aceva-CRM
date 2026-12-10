import { describe, expect, it } from 'vitest';
import { SheetRuleError } from './sheet-rule-error';
import { escapeLike, filtersOfQuery, isFiltered, withLiteralSearch } from './sheet-rows-query';

describe('escapeLike', () => {
  it('makes %, _ and the escape character ordinary letters', () => {
    expect(escapeLike('50%')).toBe('50\\%');
    expect(escapeLike('a_b')).toBe('a\\_b');
    expect(escapeLike('a\\b')).toBe('a\\\\b');
    expect(escapeLike('%_\\')).toBe('\\%\\_\\\\');
  });

  it('leaves everything else alone', () => {
    expect(escapeLike('Internet top-up 2026')).toBe('Internet top-up 2026');
    expect(escapeLike('')).toBe('');
    expect(escapeLike('JE-2026-0042')).toBe('JE-2026-0042');
  });
});

describe('filtersOfQuery', () => {
  it('defaults: the books, page 1 of 1,000, newest first, no filter', () => {
    expect(filtersOfQuery({})).toEqual({
      from: null,
      to: null,
      status: 'in_books',
      accountIds: [],
      clientIds: [],
      projectIds: [],
      empIds: [],
      group: null,
      currency: null,
      q: null,
      page: 1,
      pageSize: 1000,
      sort: 'date_desc',
    });
  });

  it('carries every filter and lower-cases ids', () => {
    const id = '3F2B8C1E-5D4A-4E9B-8A7C-1D2E3F4A5B6C';
    const f = filtersOfQuery({ from: '2026-11-01', to: '2026-11-30', status: 'reversed', account: [id], client: [id], project: [id], emp: ['ACV-0010'], group: 'expense', currency: 'USD', q: '  hello ', page: 3, pageSize: 50, sort: 'date_asc' });
    expect(f).toMatchObject({ from: '2026-11-01', to: '2026-11-30', status: 'reversed', accountIds: [id.toLowerCase()], clientIds: [id.toLowerCase()], projectIds: [id.toLowerCase()], empIds: ['ACV-0010'], group: 'expense', currency: 'USD', q: 'hello', page: 3, pageSize: 50, sort: 'date_asc' });
  });

  it('a range that ends before it starts is 400 bad_range; one open end is fine; equal days are fine', () => {
    const err = (() => {
      try {
        filtersOfQuery({ from: '2026-11-30', to: '2026-11-01' });
      } catch (e) {
        return e as SheetRuleError;
      }
      return null;
    })();
    expect(err).toBeInstanceOf(SheetRuleError);
    expect(err).toMatchObject({ status: 400, code: 'bad_range' });
    expect(() => filtersOfQuery({ from: '2026-11-30' })).not.toThrow();
    expect(() => filtersOfQuery({ to: '2026-11-30' })).not.toThrow();
    expect(() => filtersOfQuery({ from: '2026-11-30', to: '2026-11-30' })).not.toThrow();
  });

  it('a blank search text is no search', () => {
    expect(filtersOfQuery({ q: '   ' }).q).toBeNull();
  });
});

describe('withLiteralSearch', () => {
  it('escapes only the search text', () => {
    const f = withLiteralSearch(filtersOfQuery({ q: '50%_off', status: 'draft' }));
    expect(f.q).toBe('50\\%\\_off');
    expect(f.status).toBe('draft');
  });

  it('returns the filters as they are when there is no search', () => {
    const f = filtersOfQuery({});
    expect(withLiteralSearch(f)).toBe(f);
  });
});

describe('isFiltered', () => {
  it('the status, the range and the paging are not filters', () => {
    expect(isFiltered(filtersOfQuery({ status: 'all', from: '2026-01-01', to: '2026-12-31', page: 2 }))).toBe(false);
  });

  it('every other filter is', () => {
    const id = '3f2b8c1e-5d4a-4e9b-8a7c-1d2e3f4a5b6c';
    for (const query of [{ account: [id] }, { client: [id] }, { project: [id] }, { emp: ['ACV-0010'] }, { group: 'income' as const }, { currency: 'PKR' as const }, { q: 'x' }]) {
      expect(isFiltered(filtersOfQuery(query)), JSON.stringify(query)).toBe(true);
    }
  });
});
