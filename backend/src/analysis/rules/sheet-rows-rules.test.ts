import { describe, expect, it } from 'vitest';
import { SheetRuleError } from './sheet-rule-error';
import {
  ENTRY_CREATE_PERMISSION,
  PAYROLL_SOURCES,
  REVERSAL_CHAIN_DEPTH,
  SHEET_DEFAULT_PAGE_SIZE,
  SHEET_MAX_PAGE_SIZE,
  SHEET_MAX_ROWS,
  SHEET_STATUS_FILTERS,
  assertRowCap,
  canSeePayrollLines,
  compareEntryNumbers,
  compareSheetRows,
  computeTotals,
  groupedInt,
  hiddenSources,
  includesUnposted,
  isPayrollChain,
  isPayrollRelated,
  isRealDay,
  isRowVisible,
  matchesFilters,
  normalizeRowQuery,
  pageCount,
  pageWindow,
  rowEditMode,
  rowWhere,
  shownStatus,
  sortRows,
  statusWhere,
  totalsBalance,
  type EditModeActor,
  type EditModeEntry,
  type SheetRowFacts,
  type SheetRowFilters,
  type SheetStatusFilter,
  type TotalsRow,
} from './sheet-rows-rules';

const A1 = '3f2b8c1e-5d4a-4e9b-8a7c-1d2e3f4a5b6c';
const A2 = '4a2b8c1e-5d4a-4e9b-8a7c-1d2e3f4a5b6d';
const P1 = '5b3c9d2f-6e5b-4fac-9b8d-2e3f4a5b6c7d';

/** Run a function and return the error it throws (the test fails when it does not throw). */
function thrown(fn: () => unknown): SheetRuleError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(SheetRuleError);
    return error as SheetRuleError;
  }
  throw new Error('expected an error');
}

const FINANCE = ['finance.view', 'sheet.view', 'sheet.import', 'insights.view', ENTRY_CREATE_PERMISSION, 'payroll.view'];
const DIRECTOR = ['finance.view', 'sheet.view', 'finance.export', 'finance.entry_approve', 'payroll.view'];
const NO_PAYROLL = ['finance.view', 'sheet.view'];

/* ------------------------------------------------------------------ the query */

describe('normalizeRowQuery: defaults', () => {
  it('an empty query means the books, page 1, 1,000 lines a page and no other filter', () => {
    expect(normalizeRowQuery({})).toEqual({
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
      pageSize: SHEET_DEFAULT_PAGE_SIZE,
    });
    expect(SHEET_DEFAULT_PAGE_SIZE).toBe(1000);
    expect(SHEET_MAX_PAGE_SIZE).toBe(2000);
  });

  it('blank and missing values are "no filter" (a screen sends empty fields)', () => {
    const f = normalizeRowQuery({ from: '', to: '  ', status: '', account: '', client: ' ', project: undefined, emp: null, group: '', currency: '', q: '   ', page: '', pageSize: '' });
    expect(f.from).toBeNull();
    expect(f.to).toBeNull();
    expect(f.status).toBe('in_books');
    expect(f.accountIds).toEqual([]);
    expect(f.q).toBeNull();
    expect(f.page).toBe(1);
    expect(f.pageSize).toBe(1000);
  });
});

describe('normalizeRowQuery: every filter', () => {
  it('takes the whole query of the design', () => {
    const f = normalizeRowQuery({
      from: '2026-11-01',
      to: '2026-11-30',
      status: 'posted',
      account: `${A1}, ${A2}`,
      client: P1,
      project: A1,
      emp: 'ACV-0010,ACV-0004',
      group: 'expense',
      currency: 'usd',
      q: '  internet  ',
      page: '3',
      pageSize: '500',
    });
    expect(f).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
      status: 'posted',
      accountIds: [A1, A2],
      clientIds: [P1],
      projectIds: [A1],
      empIds: ['ACV-0010', 'ACV-0004'],
      group: 'expense',
      currency: 'USD',
      q: 'internet',
      page: 3,
      pageSize: 500,
    });
  });

  it('numbers are accepted for page and pageSize', () => {
    const f = normalizeRowQuery({ page: 2, pageSize: 2000 });
    expect(f.page).toBe(2);
    expect(f.pageSize).toBe(2000);
  });

  it('ids are lower-cased and repeats are dropped, empty list items are ignored', () => {
    const f = normalizeRowQuery({ account: `${A1.toUpperCase()},${A1},,${A2}, ` });
    expect(f.accountIds).toEqual([A1, A2]);
  });

  it('every status value is accepted', () => {
    for (const status of SHEET_STATUS_FILTERS) expect(normalizeRowQuery({ status }).status).toBe(status);
  });

  it('every group is accepted', () => {
    for (const group of ['asset', 'liability', 'equity', 'income', 'expense']) expect(normalizeRowQuery({ group }).group).toBe(group);
  });

  it('a one-day range is allowed (from equals to)', () => {
    expect(normalizeRowQuery({ from: '2026-11-19', to: '2026-11-19' }).from).toBe('2026-11-19');
  });

  it('only from, or only to, is allowed', () => {
    expect(normalizeRowQuery({ from: '2026-11-01' }).to).toBeNull();
    expect(normalizeRowQuery({ to: '2026-11-30' }).from).toBeNull();
  });
});

describe('normalizeRowQuery: refusals', () => {
  const codeOf = (raw: Parameters<typeof normalizeRowQuery>[0]) => thrown(() => normalizeRowQuery(raw)).code;

  it('a day that does not exist or is not a day is 400 bad_range', () => {
    for (const bad of ['2026-02-30', '2026-13-01', '2026-00-10', '2026-11-31', 'yesterday', '19-11-2026', '2026-1-1', '2026-11-19T10:00:00Z']) {
      expect(codeOf({ from: bad })).toBe('bad_range');
      expect(codeOf({ to: bad })).toBe('bad_range');
    }
    expect(thrown(() => normalizeRowQuery({ from: '2026-02-29' })).status).toBe(400); // 2026 is not a leap year
    expect(normalizeRowQuery({ from: '2028-02-29' }).from).toBe('2028-02-29'); // 2028 is
  });

  it('a range that ends before it starts is 400 bad_range', () => {
    const error = thrown(() => normalizeRowQuery({ from: '2026-11-30', to: '2026-11-01' }));
    expect(error.status).toBe(400);
    expect(error.code).toBe('bad_range');
    expect(error.message).toBe('The range ends before it starts');
  });

  it('an unknown status, group or currency is 400 bad_filter', () => {
    expect(codeOf({ status: 'deleted' })).toBe('bad_filter');
    expect(codeOf({ status: 'IN_BOOKS' })).toBe('bad_filter');
    expect(codeOf({ group: 'revenue' })).toBe('bad_filter');
    expect(codeOf({ currency: 'EUR' })).toBe('bad_filter');
  });

  it('an account, client or project that is not an id is 400 bad_filter, and the message does not repeat a huge value', () => {
    expect(codeOf({ account: 'abc' })).toBe('bad_filter');
    expect(codeOf({ client: `${A1},not-an-id` })).toBe('bad_filter');
    expect(codeOf({ project: '1; DROP TABLE journal_lines' })).toBe('bad_filter');
    const huge = 'x'.repeat(5000);
    expect(thrown(() => normalizeRowQuery({ account: huge })).message.length).toBeLessThan(120);
  });

  it('an employee that is not an Emp-ID is 400 bad_filter', () => {
    expect(codeOf({ emp: 'ACV-1' })).toBe('bad_filter');
    expect(codeOf({ emp: 'acv-0010' })).toBe('bad_filter');
    expect(codeOf({ emp: 'ACV-0010,bob' })).toBe('bad_filter');
  });

  it('more than 100 values in one list is 400 bad_filter', () => {
    const ids = Array.from({ length: 101 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`).join(',');
    expect(codeOf({ account: ids })).toBe('bad_filter');
    const hundred = Array.from({ length: 100 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`).join(',');
    expect(normalizeRowQuery({ account: hundred }).accountIds).toHaveLength(100);
  });

  it('a list or an object where text is expected (a query string such as ?q[]=x) is 400 bad_filter', () => {
    expect(codeOf({ q: ['a', 'b'] })).toBe('bad_filter');
    expect(codeOf({ account: [A1] })).toBe('bad_filter');
    expect(codeOf({ status: { $ne: 'posted' } })).toBe('bad_filter');
    expect(codeOf({ page: true })).toBe('bad_filter');
  });

  it('page and pageSize must be whole numbers in range', () => {
    expect(codeOf({ page: '0' })).toBe('bad_filter');
    expect(codeOf({ page: '-1' })).toBe('bad_filter');
    expect(codeOf({ page: '1.5' })).toBe('bad_filter');
    expect(codeOf({ page: '1e3' })).toBe('bad_filter');
    expect(codeOf({ page: 'abc' })).toBe('bad_filter');
    expect(codeOf({ pageSize: '0' })).toBe('bad_filter');
    expect(codeOf({ pageSize: '2001' })).toBe('bad_filter');
    expect(codeOf({ pageSize: 99999999999 })).toBe('bad_filter');
    expect(codeOf({ page: Number.NaN })).toBe('bad_filter');
    expect(normalizeRowQuery({ pageSize: '2000' }).pageSize).toBe(2000);
  });
});

describe('normalizeRowQuery: the search text', () => {
  it('is trimmed and keeps unicode (names in Urdu, accents, emoji)', () => {
    expect(normalizeRowQuery({ q: ' café 日本語 اردو ' }).q).toBe('café 日本語 اردو');
    expect(normalizeRowQuery({ q: '😀 launch' }).q).toBe('😀 launch');
  });

  it('may be 100 characters, not 101 (an emoji counts as one)', () => {
    expect(normalizeRowQuery({ q: 'a'.repeat(100) }).q).toHaveLength(100);
    expect(thrown(() => normalizeRowQuery({ q: 'a'.repeat(101) })).code).toBe('bad_filter');
    expect([...(normalizeRowQuery({ q: '😀'.repeat(100) }).q ?? '')]).toHaveLength(100);
    expect(thrown(() => normalizeRowQuery({ q: '😀'.repeat(101) })).code).toBe('bad_filter');
  });

  it('a NUL byte or any control character is refused (the database cannot store a NUL)', () => {
    for (const bad of ['a\u0000b', 'tab\there', 'line\nbreak', '\u0085next-line', '\u007fdel']) {
      expect(thrown(() => normalizeRowQuery({ q: bad })).code).toBe('bad_filter');
    }
  });

  it('formula-looking text is just text here (the file, not the search, neutralises it)', () => {
    expect(normalizeRowQuery({ q: '=HYPERLINK("x")' }).q).toBe('=HYPERLINK("x")');
  });

  it('% and _ are kept as typed', () => {
    expect(normalizeRowQuery({ q: '100%_done' }).q).toBe('100%_done');
  });
});

describe('isRealDay and groupedInt', () => {
  it('a real day is a day that exists', () => {
    expect(isRealDay('2026-11-19')).toBe(true);
    expect(isRealDay('2028-02-29')).toBe(true);
    expect(isRealDay('2026-02-29')).toBe(false);
    expect(isRealDay('2026-04-31')).toBe(false);
    expect(isRealDay('')).toBe(false);
  });

  it('groupedInt puts commas in whole numbers', () => {
    expect(groupedInt(0)).toBe('0');
    expect(groupedInt(999)).toBe('999');
    expect(groupedInt(1000)).toBe('1,000');
    expect(groupedInt(20001)).toBe('20,001');
    expect(groupedInt(1234567)).toBe('1,234,567');
  });
});

/* ------------------------------------------------------------------ status */

describe('statusWhere (design 4.4)', () => {
  it('in_books is every posted entry (an entry that was reversed stays in: it and its reversal cancel to zero)', () => {
    expect(statusWhere('in_books')).toEqual({ status: 'posted' });
  });

  it('posted is posted and NOT reversed', () => {
    expect(statusWhere('posted')).toEqual({ status: 'posted', NOT: { reversedBy: { some: { status: 'posted' } } } });
  });

  it('reversed is posted with a posted reversal (the logic of JournalService.list)', () => {
    expect(statusWhere('reversed')).toEqual({ status: 'posted', reversedBy: { some: { status: 'posted' } } });
  });

  it('draft, pending_approval and rejected are as stored; all has no filter', () => {
    expect(statusWhere('draft')).toEqual({ status: 'draft' });
    expect(statusWhere('pending_approval')).toEqual({ status: 'pending_approval' });
    expect(statusWhere('rejected')).toEqual({ status: 'rejected' });
    expect(statusWhere('all')).toEqual({});
  });

  it('every filter value has an answer, and a value that is not a status is refused', () => {
    for (const s of SHEET_STATUS_FILTERS) expect(() => statusWhere(s)).not.toThrow();
    expect(thrown(() => statusWhere('bogus' as SheetStatusFilter)).code).toBe('bad_filter');
  });

  it('the answer is a new object every time (a caller can add to it)', () => {
    const a = statusWhere('in_books');
    (a as unknown as Record<string, unknown>).extra = 1;
    expect(statusWhere('in_books')).toEqual({ status: 'posted' });
  });
});

describe('includesUnposted and shownStatus', () => {
  it('the answer says includesUnposted for every filter that can show a line that is not posted', () => {
    expect(includesUnposted('in_books')).toBe(false);
    expect(includesUnposted('posted')).toBe(false);
    expect(includesUnposted('reversed')).toBe(false);
    expect(includesUnposted('all')).toBe(true);
    expect(includesUnposted('draft')).toBe(true);
    expect(includesUnposted('pending_approval')).toBe(true);
    expect(includesUnposted('rejected')).toBe(true);
  });

  it('a posted entry whose reversal is posted shows reversed; nothing else does', () => {
    expect(shownStatus('posted', 'posted')).toBe('reversed');
    expect(shownStatus('posted', 'pending_approval')).toBe('posted');
    expect(shownStatus('posted', 'draft')).toBe('posted');
    expect(shownStatus('posted', 'rejected')).toBe('posted');
    expect(shownStatus('posted', null)).toBe('posted');
    expect(shownStatus('posted', undefined)).toBe('posted');
    expect(shownStatus('draft', 'posted')).toBe('draft');
    expect(shownStatus('rejected', null)).toBe('rejected');
  });
});

/* ------------------------------------------------------------------ rule S1 */

describe('rule S1: payroll lines are hidden from people without payroll.view', () => {
  it('payroll, payroll_payment and advance are the three sources', () => {
    expect([...PAYROLL_SOURCES]).toEqual(['payroll', 'payroll_payment', 'advance']);
  });

  it('a caller with payroll.view hides nothing; without it the three sources are hidden', () => {
    expect(canSeePayrollLines(FINANCE)).toBe(true);
    expect(hiddenSources(FINANCE)).toEqual([]);
    expect(canSeePayrollLines(NO_PAYROLL)).toBe(false);
    expect(hiddenSources(NO_PAYROLL)).toEqual(['payroll', 'payroll_payment', 'advance']);
    expect(hiddenSources([])).toEqual(['payroll', 'payroll_payment', 'advance']);
  });

  it('isRowVisible: a payroll entry is hidden from a caller without payroll.view, every other source shows', () => {
    for (const source of PAYROLL_SOURCES) {
      expect(isRowVisible({ source }, NO_PAYROLL)).toBe(false);
      expect(isRowVisible({ source }, FINANCE)).toBe(true);
    }
    for (const source of ['manual', 'invoice', 'bill', 'payment', 'transfer', 'revaluation', 'opening'] as const) {
      expect(isRowVisible({ source }, NO_PAYROLL)).toBe(true);
    }
  });

  it('a reversal of a payroll entry is payroll related too (it mirrors the same employee lines) when the caller says what it reverses', () => {
    expect(isPayrollRelated('reversal', 'payroll')).toBe(true);
    expect(isPayrollRelated('reversal', 'advance')).toBe(true);
    expect(isPayrollRelated('reversal', 'invoice')).toBe(false);
    expect(isPayrollRelated('reversal', null)).toBe(false);
    expect(isPayrollRelated('reversal')).toBe(false);
    expect(isPayrollRelated('manual', 'payroll')).toBe(false); // only a reversal is judged by what it reverses
    expect(isRowVisible({ source: 'reversal', reversalOfSource: 'payroll' }, NO_PAYROLL)).toBe(false);
    expect(isRowVisible({ source: 'reversal', reversalOfSource: 'payroll' }, FINANCE)).toBe(true);
  });

  it('a chain of reversals is judged as a whole: a reversal of a reversal of an advance is payroll related (review fix F2b)', () => {
    expect(isPayrollChain(['reversal', 'reversal', 'advance'])).toBe(true);
    expect(isPayrollChain(['reversal', 'reversal', 'reversal', 'payroll'])).toBe(true);
    expect(isPayrollChain(['reversal', 'payroll_payment'])).toBe(true);
    expect(isPayrollChain(['advance'])).toBe(true);
    expect(isPayrollChain(['reversal', 'reversal', 'manual'])).toBe(false);
    expect(isPayrollChain(['manual'])).toBe(false);
    expect(isPayrollChain([])).toBe(false);
  });

  it('a chain longer than the depth the filter looks at is treated as payroll related (fail closed), whatever its root is', () => {
    expect(REVERSAL_CHAIN_DEPTH).toBe(5);
    const reversals = (n: number) => Array.from({ length: n }, () => 'reversal' as const);
    expect(isPayrollChain([...reversals(4), 'manual'])).toBe(false); // five entries: the deepest the filter checks
    expect(isPayrollChain([...reversals(5), 'manual'])).toBe(true); // six entries: too deep to prove, so hidden
  });
});

/* ------------------------------------------------------------------ the filter, in SQL shape and in memory */

function filters(raw: Parameters<typeof normalizeRowQuery>[0] = {}): SheetRowFilters {
  return normalizeRowQuery(raw);
}

function facts(overrides: Partial<SheetRowFacts> = {}): SheetRowFacts {
  return {
    date: '2026-11-18',
    entryStatus: 'posted',
    reversalStatus: null,
    source: 'manual',
    currency: 'PKR',
    projectId: null,
    accountId: A1,
    accountGroup: 'expense',
    partyId: null,
    partyName: null,
    empId: null,
    entryNumber: 'JE-2026-0042',
    entryDescription: 'Internet top-up',
    lineDescription: null,
    ...overrides,
  };
}

describe('rowWhere: the line filter in the shape Prisma takes', () => {
  it('no filters: only the status condition (the books)', () => {
    expect(rowWhere(filters(), FINANCE)).toEqual({ entry: { AND: [{ status: 'posted' }] } });
  });

  it('the whole design: dates, currency, project, account, client, emp, group and the search text', () => {
    const where = rowWhere(
      filters({ from: '2026-11-01', to: '2026-11-30', status: 'all', currency: 'USD', project: A1, account: A2, client: P1, emp: 'ACV-0010', group: 'income', q: 'ads' }),
      FINANCE,
    );
    expect(where.entry.AND).toEqual([
      {},
      { entryDate: { gte: new Date('2026-11-01T00:00:00.000Z'), lte: new Date('2026-11-30T00:00:00.000Z') } },
      { currency: 'USD' },
      { projectId: { in: [A1] } },
    ]);
    expect(where.accountId).toEqual({ in: [A2] });
    expect(where.partyId).toEqual({ in: [P1] });
    expect(where.employee).toEqual({ empId: { in: ['ACV-0010'] } });
    expect(where.account).toEqual({ group: 'income' });
    const contains = { contains: 'ads', mode: 'insensitive' };
    expect(where.AND).toEqual([{ OR: [{ description: contains }, { entry: { number: contains } }, { entry: { description: contains } }, { party: { name: contains } }] }]);
  });

  it('only from, or only to, gives one bound', () => {
    expect(rowWhere(filters({ from: '2026-11-01' }), FINANCE).entry.AND[1]).toEqual({ entryDate: { gte: new Date('2026-11-01T00:00:00.000Z') } });
    expect(rowWhere(filters({ to: '2026-11-30' }), FINANCE).entry.AND[1]).toEqual({ entryDate: { lte: new Date('2026-11-30T00:00:00.000Z') } });
  });

  it('the posted filter keeps its NOT beside the other conditions (no two conditions share a key)', () => {
    const where = rowWhere(filters({ status: 'posted', currency: 'PKR' }), NO_PAYROLL);
    expect(where.entry.AND[0]).toEqual({ status: 'posted', NOT: { reversedBy: { some: { status: 'posted' } } } });
    expect(where.entry.AND).toHaveLength(4);
  });

  it('rule S1: without payroll.view the three sources are excluded, and so are reversals of them (and entries that reverse nothing stay)', () => {
    const where = rowWhere(filters(), NO_PAYROLL);
    const hidden = ['payroll', 'payroll_payment', 'advance'];
    // The first level is the entry the reversal reverses (as before); below it the filter follows the chain of reversals to the
    // fifth entry, which must reverse nothing (review fix F2b: a reversal of a reversal of an advance is hidden too).
    const level = (inner: object) => ({ source: { notIn: hidden }, OR: [{ reversalOfId: null }, { reversalOf: inner }] });
    const last = { source: { notIn: hidden }, reversalOfId: null };
    expect(where.entry.AND).toEqual([{ status: 'posted' }, { source: { notIn: hidden } }, { OR: [{ reversalOfId: null }, { reversalOf: level(level(level(last))) }] }]);
    const reversalOf = (where.entry.AND[2] as { OR: Array<Record<string, unknown>> }).OR[1].reversalOf as { source: unknown };
    expect(reversalOf.source).toEqual({ notIn: hidden });
  });

  it('rule S1: the filter reaches exactly REVERSAL_CHAIN_DEPTH entries (the entry plus four levels of what it reverses)', () => {
    const where = rowWhere(filters(), NO_PAYROLL);
    let levels = 1; // the entry itself
    let node = (where.entry.AND[2] as { OR: Array<Record<string, unknown>> }).OR[1].reversalOf as { OR?: Array<Record<string, unknown>>; reversalOfId?: null } | undefined;
    while (node) {
      levels += 1;
      node = node.OR ? (node.OR[1].reversalOf as typeof node) : undefined;
    }
    expect(levels).toBe(REVERSAL_CHAIN_DEPTH);
  });

  it('with payroll.view there is no S1 condition', () => {
    expect(JSON.stringify(rowWhere(filters(), DIRECTOR))).not.toContain('notIn');
  });

  it('the lists are copies (changing the where does not change the filters)', () => {
    const f = filters({ account: A1 });
    const where = rowWhere(f, FINANCE);
    where.accountId?.in.push('x');
    expect(f.accountIds).toEqual([A1]);
  });
});

describe('matchesFilters: the same rules in memory', () => {
  const ok = (row: SheetRowFacts, raw: Parameters<typeof normalizeRowQuery>[0] = {}, permissions: readonly string[] = FINANCE) => matchesFilters(row, filters(raw), permissions);

  it('no filters: a posted row matches, a draft does not (the default is the books)', () => {
    expect(ok(facts())).toBe(true);
    expect(ok(facts({ entryStatus: 'draft' }))).toBe(false);
    expect(ok(facts({ entryStatus: 'pending_approval' }))).toBe(false);
    expect(ok(facts({ entryStatus: 'rejected' }))).toBe(false);
  });

  it('status: in_books keeps a reversed original; posted drops it; reversed keeps only it', () => {
    const reversed = facts({ reversalStatus: 'posted' });
    expect(ok(reversed, { status: 'in_books' })).toBe(true);
    expect(ok(reversed, { status: 'posted' })).toBe(false);
    expect(ok(reversed, { status: 'reversed' })).toBe(true);
    expect(ok(facts(), { status: 'reversed' })).toBe(false);
    expect(ok(facts({ reversalStatus: 'pending_approval' }), { status: 'posted' })).toBe(true); // reversal not posted yet
    expect(ok(facts({ reversalStatus: 'pending_approval' }), { status: 'reversed' })).toBe(false);
  });

  it('status: all, draft, pending_approval, rejected', () => {
    for (const s of ['draft', 'pending_approval', 'rejected', 'posted'] as const) {
      expect(ok(facts({ entryStatus: s }), { status: 'all' })).toBe(true);
      expect(ok(facts({ entryStatus: s }), { status: s })).toBe(true);
    }
    expect(ok(facts({ entryStatus: 'draft' }), { status: 'pending_approval' })).toBe(false);
    expect(ok(facts({ entryStatus: 'rejected' }), { status: 'draft' })).toBe(false);
  });

  it('date: the bounds are inclusive', () => {
    const row = facts({ date: '2026-11-18' });
    expect(ok(row, { from: '2026-11-18', to: '2026-11-18' })).toBe(true);
    expect(ok(row, { from: '2026-11-19' })).toBe(false);
    expect(ok(row, { to: '2026-11-17' })).toBe(false);
    expect(ok(row, { from: '2026-11-01', to: '2026-11-30' })).toBe(true);
  });

  it('account, client, project and emp need the line to carry one of the listed values', () => {
    expect(ok(facts({ accountId: A1 }), { account: `${A1},${A2}` })).toBe(true);
    expect(ok(facts({ accountId: P1 }), { account: `${A1},${A2}` })).toBe(false);
    expect(ok(facts({ partyId: P1 }), { client: P1 })).toBe(true);
    expect(ok(facts({ partyId: null }), { client: P1 })).toBe(false);
    expect(ok(facts({ projectId: A2 }), { project: A2 })).toBe(true);
    expect(ok(facts({ projectId: null }), { project: A2 })).toBe(false);
    expect(ok(facts({ empId: 'ACV-0010' }), { emp: 'ACV-0004,ACV-0010' })).toBe(true);
    expect(ok(facts({ empId: null }), { emp: 'ACV-0010' })).toBe(false);
  });

  it('group and currency', () => {
    expect(ok(facts({ accountGroup: 'income' }), { group: 'income' })).toBe(true);
    expect(ok(facts({ accountGroup: 'expense' }), { group: 'income' })).toBe(false);
    expect(ok(facts({ currency: 'USD' }), { currency: 'USD' })).toBe(true);
    expect(ok(facts({ currency: 'PKR' }), { currency: 'USD' })).toBe(false);
  });

  it('q matches the line text, the entry text, the entry number or the client name, without case', () => {
    expect(ok(facts({ lineDescription: 'Harbor launch ads' }), { q: 'HARBOR' })).toBe(true);
    expect(ok(facts({ entryDescription: 'Internet top-up' }), { q: 'top-up' })).toBe(true);
    expect(ok(facts({ entryNumber: 'JE-2026-0042' }), { q: 'je-2026-0042' })).toBe(true);
    expect(ok(facts({ partyName: 'Acme Traders' }), { q: 'traders' })).toBe(true);
    expect(ok(facts({ partyName: null, lineDescription: null }), { q: 'zzz' })).toBe(false);
    expect(ok(facts(), { q: '%' })).toBe(false); // a percent sign is text, not a wildcard
  });

  it('every filter must match at once', () => {
    const row = facts({ date: '2026-11-18', accountId: A1, currency: 'PKR' });
    expect(ok(row, { from: '2026-11-01', account: A1, currency: 'PKR', group: 'expense' })).toBe(true);
    expect(ok(row, { from: '2026-11-01', account: A1, currency: 'PKR', group: 'income' })).toBe(false);
  });

  it('rule S1 applies in memory too', () => {
    expect(ok(facts({ source: 'payroll' }), {}, NO_PAYROLL)).toBe(false);
    expect(ok(facts({ source: 'payroll' }), {}, FINANCE)).toBe(true);
    expect(ok(facts({ source: 'reversal', reversalOfSource: 'advance' }), {}, NO_PAYROLL)).toBe(false);
    expect(ok(facts({ source: 'reversal', reversalOfSource: 'invoice' }), {}, NO_PAYROLL)).toBe(true);
  });
});

/* ------------------------------------------------------------------ sorting and paging */

describe('entry numbers and the order of the sheet', () => {
  it('compareEntryNumbers: the year, then the running number as a number', () => {
    expect(compareEntryNumbers('JE-2026-0071', 'JE-2026-0042')).toBeGreaterThan(0);
    expect(compareEntryNumbers('JE-2026-0042', 'JE-2026-0071')).toBeLessThan(0);
    expect(compareEntryNumbers('JE-2026-0042', 'JE-2026-0042')).toBe(0);
    expect(compareEntryNumbers('JE-2027-0001', 'JE-2026-9999')).toBeGreaterThan(0);
    expect(compareEntryNumbers('JE-2026-10000', 'JE-2026-9999')).toBeGreaterThan(0); // as text it would be smaller
    expect(compareEntryNumbers('JE-2026-0100', 'JE-2026-0099')).toBeGreaterThan(0);
  });

  it('anything that is not an entry number is compared as text and never throws', () => {
    expect(compareEntryNumbers('abc', 'abd')).toBeLessThan(0);
    expect(compareEntryNumbers('', '')).toBe(0);
    expect(compareEntryNumbers('JE-2026-0001', 'zzz')).toBeLessThan(0);
    expect(compareEntryNumbers('JE-20x6-0001', 'JE-2026-0001')).not.toBe(0);
  });

  it('compareSheetRows: date newest first, then entry number newest first, then line order', () => {
    const rows = [
      { id: 'a', date: '2026-11-18', entryNumber: 'JE-2026-0042', lineNo: 2 },
      { id: 'b', date: '2026-11-19', entryNumber: 'JE-2026-0041', lineNo: 1 },
      { id: 'c', date: '2026-11-18', entryNumber: 'JE-2026-0042', lineNo: 1 },
      { id: 'd', date: '2026-11-18', entryNumber: 'JE-2026-0043', lineNo: 1 },
      { id: 'e', date: '2026-10-31', entryNumber: 'JE-2026-0099', lineNo: 1 },
    ];
    expect(sortRows(rows).map((r) => r.id)).toEqual(['b', 'd', 'c', 'a', 'e']);
  });

  it('compareSheetRows on its own: a negative number puts the first row first', () => {
    const newer = { date: '2026-11-19', entryNumber: 'JE-2026-0001', lineNo: 1 };
    const older = { date: '2026-11-18', entryNumber: 'JE-2026-0099', lineNo: 1 };
    expect(compareSheetRows(newer, older)).toBeLessThan(0);
    expect(compareSheetRows(older, newer)).toBeGreaterThan(0);
    expect(compareSheetRows(newer, { ...newer })).toBe(0);
    expect(compareSheetRows({ ...newer, entryNumber: 'JE-2026-10000' }, { ...newer, entryNumber: 'JE-2026-9999' })).toBeLessThan(0);
    expect(compareSheetRows({ ...newer, lineNo: 1 }, { ...newer, lineNo: 2 })).toBeLessThan(0);
  });

  it('sortRows does not change its input and an empty list is fine', () => {
    const rows = [
      { date: '2026-11-01', entryNumber: 'JE-2026-0001', lineNo: 1 },
      { date: '2026-11-02', entryNumber: 'JE-2026-0002', lineNo: 1 },
    ];
    const copy = JSON.parse(JSON.stringify(rows));
    const sorted = sortRows(rows);
    expect(rows).toEqual(copy);
    expect(sorted).not.toBe(rows);
    expect(sortRows([])).toEqual([]);
  });

  it('compareSheetRows is a consistent order (sorting twice, or reversed, gives the same result)', () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ date: `2026-11-${String(1 + (i % 5)).padStart(2, '0')}`, entryNumber: `JE-2026-${String(10 + (i % 7)).padStart(4, '0')}`, lineNo: 1 + (i % 3), i }));
    const once = sortRows(rows);
    expect(sortRows([...rows].reverse()).map((r) => `${r.date}${r.entryNumber}${r.lineNo}`)).toEqual(once.map((r) => `${r.date}${r.entryNumber}${r.lineNo}`));
  });
});

describe('paging and the 20,000 cap', () => {
  it('the cap is 20,000', () => {
    expect(SHEET_MAX_ROWS).toBe(20_000);
  });

  it('pageWindow gives skip and take (pages count from 1)', () => {
    expect(pageWindow(1, 1000)).toEqual({ skip: 0, take: 1000 });
    expect(pageWindow(3, 500)).toEqual({ skip: 1000, take: 500 });
    expect(pageWindow(10, 2000)).toEqual({ skip: 18000, take: 2000 });
  });

  it('pageCount: how many pages of 2,000 the screen reads until it has `total` lines', () => {
    expect(pageCount(0, 2000)).toBe(0);
    expect(pageCount(1, 2000)).toBe(1);
    expect(pageCount(2000, 2000)).toBe(1);
    expect(pageCount(2001, 2000)).toBe(2);
    expect(pageCount(20000, 2000)).toBe(10);
    expect(pageCount(-5, 2000)).toBe(0);
  });

  it('assertRowCap: 20,000 lines are fine, 20,001 are refused with 400 too_many_rows and the total', () => {
    expect(() => assertRowCap(0)).not.toThrow();
    expect(() => assertRowCap(20_000)).not.toThrow();
    const error = thrown(() => assertRowCap(20_001));
    expect(error.status).toBe(400);
    expect(error.code).toBe('too_many_rows');
    expect(error.extra).toEqual({ total: 20_001 });
    expect(error.message).toBe('This view has 20,001 lines. Narrow the dates or add a filter so it has at most 20,000');
    expect(error.body()).toMatchObject({ statusCode: 400, code: 'too_many_rows', total: 20_001 });
  });

  it('a test can pass a smaller cap', () => {
    expect(() => assertRowCap(5, 5)).not.toThrow();
    expect(thrown(() => assertRowCap(6, 5)).extra).toEqual({ total: 6 });
  });
});

/* ------------------------------------------------------------------ totals */

const line = (debit: string, credit = '0.00', currency = 'PKR', baseDebit = debit, baseCredit = credit): TotalsRow => ({ currency, debit, credit, baseDebit, baseCredit });

describe('computeTotals (design Example A, the server side)', () => {
  it('Example A: six debit lines add up to 68500.30 exactly (floating point cannot even add 0.10 and 0.20)', () => {
    const values = ['15000.00', '42000.00', '8000.00', '3500.00', '0.10', '0.20'];
    expect(0.1 + 0.2).not.toBe(0.3); // the float trap the design names
    expect(computeTotals([line('0.10'), line('0.20')]).debit).toBe('0.30');
    const totals = computeTotals(values.map((v) => line(v)));
    expect(totals.lines).toBe(6);
    expect(totals.debit).toBe('68500.30');
    expect(totals.credit).toBe('0.00');
    expect(totals.byCurrency).toEqual([{ currency: 'PKR', debit: '68500.30', credit: '0.00' }]);
  });

  it('an empty set is zero lines, zero totals and no currency rows', () => {
    expect(computeTotals([])).toEqual({ lines: 0, debit: '0.00', credit: '0.00', byCurrency: [] });
  });

  it('PKR totals are the base amounts; the entry-currency totals are per currency (PKR first, then by name)', () => {
    const totals = computeTotals([
      line('281000.00', '0.00', 'PKR'),
      line('1000.00', '0.00', 'USD', '281000.00', '0.00'),
      line('0.00', '562000.00', 'PKR'),
      line('0.00', '2000.00', 'USD', '0.00', '562000.00'),
      line('5.00', '0.00', 'EUR', '1500.00', '0.00'),
    ]);
    expect(totals.lines).toBe(5);
    expect(totals.debit).toBe('563500.00');
    expect(totals.credit).toBe('1124000.00');
    expect(totals.byCurrency).toEqual([
      { currency: 'PKR', debit: '281000.00', credit: '562000.00' },
      { currency: 'EUR', debit: '5.00', credit: '0.00' },
      { currency: 'USD', debit: '1000.00', credit: '2000.00' },
    ]);
  });

  it('a balanced set of posted rows balances to the paisa (invariant I6) and totalsBalance says so', () => {
    const totals = computeTotals([line('15000.00'), line('0.00', '15000.00'), line('12500.50'), line('0.00', '12500.50')]);
    expect(totals.debit).toBe('27500.50');
    expect(totals.credit).toBe('27500.50');
    expect(totalsBalance(totals)).toBe(true);
    expect(totalsBalance(computeTotals([line('1.00')]))).toBe(false);
  });

  it('negative amounts (a credit note, a corrected figure) add exactly', () => {
    const totals = computeTotals([line('-12500.00'), line('2500.50'), line('-0.10')]);
    expect(totals.debit).toBe('-9999.60');
    expect(computeTotals([line('0.10'), line('0.20'), line('-0.30')]).debit).toBe('0.00');
  });

  it('20,000 lines of 99999999999.99 do not lose a paisa', () => {
    const rows = Array.from({ length: 20_000 }, () => line('99999999999.99'));
    const totals = computeTotals(rows);
    expect(totals.debit).toBe('1999999999999800.00');
    expect(totals.lines).toBe(20_000);
  });

  it('many small amounts: 10,000 lines of 0.01 add up to 100.00', () => {
    expect(computeTotals(Array.from({ length: 10_000 }, () => line('0.01'))).debit).toBe('100.00');
  });
});

/* ------------------------------------------------------------------ rowEditMode (design 4.4) */

const finance: EditModeActor = { empId: 'ACV-0010', permissions: FINANCE };
const otherFinance: EditModeActor = { empId: 'ACV-0011', permissions: FINANCE };
const director: EditModeActor = { empId: 'ACV-0003', permissions: DIRECTOR };
const owner: EditModeActor = { empId: 'ACV-0001', permissions: ['finance.view', 'sheet.view', 'finance.export', 'payroll.view'] };

function entry(overrides: Partial<EditModeEntry> = {}): EditModeEntry {
  return { number: 'JE-2026-0042', status: 'posted', source: 'manual', makerEmpId: 'ACV-0010', ...overrides };
}

describe('rowEditMode: drafts', () => {
  it('draft, manual, the actor made it, holds finance.entry_create, month open: edit in place', () => {
    expect(rowEditMode(entry({ status: 'draft' }), finance, { month: '2026-11', status: 'open' })).toEqual({ mode: 'draft', code: 'ok', reason: null });
  });

  it('no period row yet (null or undefined) means open', () => {
    expect(rowEditMode(entry({ status: 'draft' }), finance, null).mode).toBe('draft');
    expect(rowEditMode(entry({ status: 'draft' }), finance, undefined).mode).toBe('draft');
  });

  it('draft made by someone else: "Only ACV-0010 can edit this draft"', () => {
    expect(rowEditMode(entry({ status: 'draft' }), otherFinance, null)).toEqual({ mode: 'locked', code: 'not_maker', reason: 'Only ACV-0010 can edit this draft' });
    expect(rowEditMode(entry({ status: 'draft' }), director, null).reason).toBe('Only ACV-0010 can edit this draft');
  });

  it('a draft made by the system: "Made by the system (payroll)"', () => {
    expect(rowEditMode(entry({ status: 'draft', source: 'payroll' }), finance, null)).toEqual({ mode: 'locked', code: 'system_entry', reason: 'Made by the system (payroll)' });
    expect(rowEditMode(entry({ status: 'draft', source: 'invoice' }), finance, null).reason).toBe('Made by the system (invoice)');
    expect(rowEditMode(entry({ status: 'draft', source: 'payroll_payment' }), finance, null).reason).toBe('Made by the system (payroll payment)');
    expect(rowEditMode(entry({ status: 'draft', source: 'reversal' }), finance, null).reason).toBe('A reversal cannot be edited here');
  });

  it('a maker who lost finance.entry_create can no longer edit the draft', () => {
    const noCreate: EditModeActor = { empId: 'ACV-0010', permissions: ['finance.view', 'sheet.view'] };
    expect(rowEditMode(entry({ status: 'draft' }), noCreate, null)).toMatchObject({ mode: 'locked', code: 'no_permission' });
  });

  it('a draft in a closed month is locked, and so is one in a month waiting for its close approval', () => {
    expect(rowEditMode(entry({ status: 'draft' }), finance, { month: '2026-10', status: 'closed' })).toEqual({
      mode: 'locked',
      code: 'period_closed',
      reason: 'October 2026 is closed. Ask the Director to reopen it',
    });
    const closing = rowEditMode(entry({ status: 'draft' }), finance, { month: '2026-10', status: 'closing' });
    expect(closing.code).toBe('period_closing');
    expect(closing.reason).toBe('October 2026 is waiting for its close approval. New entries wait until the close is approved or rejected');
  });

  it('who made it is checked before the month (a stranger is told about the maker, not the month)', () => {
    expect(rowEditMode(entry({ status: 'draft' }), otherFinance, { month: '2026-10', status: 'closed' }).code).toBe('not_maker');
  });
});

describe('rowEditMode: pending, rejected, reversed', () => {
  it('pending_approval: waiting for approval', () => {
    expect(rowEditMode(entry({ status: 'pending_approval' }), finance, null)).toEqual({
      mode: 'locked',
      code: 'waiting_approval',
      reason: 'Waiting for approval. The approver can reject it so it can be fixed',
    });
  });

  it('rejected: make a new entry', () => {
    expect(rowEditMode(entry({ status: 'rejected' }), finance, null)).toEqual({ mode: 'locked', code: 'rejected', reason: 'Rejected. Make a new entry' });
  });

  it('a posted entry with a posted reversal: "Reversed by JE-2026-0071", whoever asks', () => {
    const e = entry({ reversedBy: { number: 'JE-2026-0071', status: 'posted' } });
    for (const actor of [finance, director, owner]) {
      expect(rowEditMode(e, actor, null)).toEqual({ mode: 'locked', code: 'reversed', reason: 'Reversed by JE-2026-0071' });
    }
  });

  it('reversed wins over being corrected (the corrected copy may still wait)', () => {
    const e = entry({ reversedBy: { number: 'JE-2026-0071', status: 'posted' }, correctedBy: { number: 'JE-2026-0072', status: 'pending_approval' } });
    expect(rowEditMode(e, finance, null).code).toBe('reversed');
  });
});

describe('rowEditMode: posted manual entries are corrected', () => {
  it('posted, manual, no reversal, no correction, finance holds finance.entry_create: correction', () => {
    expect(rowEditMode(entry(), finance, null)).toEqual({ mode: 'correction', code: 'ok', reason: null });
  });

  it('any finance person may correct, not only the maker', () => {
    expect(rowEditMode(entry(), otherFinance, null).mode).toBe('correction');
  });

  it('a posted entry in a CLOSED month is still corrected (the new drafts are dated today)', () => {
    expect(rowEditMode(entry(), finance, { month: '2026-10', status: 'closed' }).mode).toBe('correction');
  });

  it('a corrected copy that is posted can be corrected again (it is a manual entry)', () => {
    expect(rowEditMode(entry({ number: 'JE-2026-0072' }), finance, null).mode).toBe('correction');
  });

  it('a live reversal that is not posted yet: "Already being corrected by JE-2026-0071"', () => {
    const e = entry({ reversedBy: { number: 'JE-2026-0071', status: 'pending_approval' } });
    expect(rowEditMode(e, finance, null)).toEqual({ mode: 'locked', code: 'being_corrected', reason: 'Already being corrected by JE-2026-0071' });
  });

  it('a live corrected copy: the copy is named ("Already being corrected by JE-2026-0072"), as in the design', () => {
    const e = entry({ reversedBy: { number: 'JE-2026-0071', status: 'draft' }, correctedBy: { number: 'JE-2026-0072', status: 'draft' } });
    expect(rowEditMode(e, finance, null)).toEqual({ mode: 'locked', code: 'being_corrected', reason: 'Already being corrected by JE-2026-0072' });
  });

  it('a rejected reversal or copy does not count: the entry can be corrected again', () => {
    const e = entry({ reversedBy: { number: 'JE-2026-0071', status: 'rejected' }, correctedBy: { number: 'JE-2026-0072', status: 'rejected' } });
    expect(rowEditMode(e, finance, null).mode).toBe('correction');
  });

  it('the Owner and the Director only read: "Posted: read-only. The finance person makes corrections"', () => {
    for (const actor of [owner, director]) {
      expect(rowEditMode(entry(), actor, null)).toEqual({ mode: 'locked', code: 'read_only', reason: 'Posted: read-only. The finance person makes corrections' });
    }
  });

  it('a person with no permissions at all is read-only too', () => {
    expect(rowEditMode(entry(), { empId: 'ACV-0099', permissions: [] }, null).code).toBe('read_only');
  });
});

describe('rowEditMode: posted entries made by the system are corrected where they were made', () => {
  it('every system source is locked, for finance and for the Owner alike', () => {
    for (const source of ['invoice', 'bill', 'payment', 'transfer', 'payroll', 'payroll_payment', 'advance', 'revaluation', 'opening'] as const) {
      for (const actor of [finance, director, owner]) {
        const mode = rowEditMode(entry({ source }), actor, null);
        expect(mode.mode).toBe('locked');
        expect(mode.code).toBe('system_entry');
      }
    }
  });

  it('the words name the document when it is known: "Made from INV-2026-0012. Correct it there"', () => {
    expect(rowEditMode(entry({ source: 'invoice', sourceDocument: 'INV-2026-0012' }), finance, null).reason).toBe('Made from INV-2026-0012. Correct it there');
  });

  it('and the kind of entry when it is not: "Made from an invoice. Correct it there"', () => {
    expect(rowEditMode(entry({ source: 'invoice' }), finance, null).reason).toBe('Made from an invoice. Correct it there');
    expect(rowEditMode(entry({ source: 'bill', sourceDocument: null }), finance, null).reason).toBe('Made from a bill. Correct it there');
    expect(rowEditMode(entry({ source: 'payroll' }), finance, null).reason).toBe('Made from payroll. Correct it there');
    expect(rowEditMode(entry({ source: 'opening' }), finance, null).reason).toBe('Made from an opening balance. Correct it there');
  });

  it('a posted reversal cannot be corrected: make a new entry', () => {
    expect(rowEditMode(entry({ source: 'reversal' }), finance, null)).toEqual({ mode: 'locked', code: 'system_entry', reason: 'A reversal cannot be corrected. Make a new entry' });
  });

  it('a system entry that is already reversed says so', () => {
    const e = entry({ source: 'invoice', reversedBy: { number: 'JE-2026-0090', status: 'posted' } });
    expect(rowEditMode(e, finance, null).code).toBe('reversed');
  });
});
