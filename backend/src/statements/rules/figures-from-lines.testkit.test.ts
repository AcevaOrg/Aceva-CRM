import { describe, expect, it } from 'vitest';
import { dec } from '../../common/money';
import { GOLDEN_ACCOUNTS, GOLDEN_ACCOUNTS_WITH_OCI, GOLDEN_ENTRIES, GOLDEN_OCI_ENTRY, GOLDEN_UNPOSTED_ENTRY, GOLDEN_WINDOWS } from './golden-fixtures';
import { figuresFromLines, figuresOfEntries, lineFactsFromEntries, type EntryStatus, type LineFact } from './figures-from-lines.testkit';
import { windowOf, type AccountFigures } from './statement-types';

/** The reference `figuresFromLines` is what the later database test holds the SQL to, so it is tested like production code. */

const fact = (over: Partial<LineFact> & { entryId: string; accountId: string; date: string }): LineFact => ({
  status: 'posted',
  debit: dec(0),
  credit: dec(0),
  foreignNet: null,
  isCash: false,
  isFx: false,
  isUsd: false,
  ...over,
});

const find = (figures: AccountFigures[], accountId: string) => figures.find((f) => f.accountId === accountId)!;
const amounts = (f: AccountFigures) => [f.beforeFrom, f.inPeriod, f.uptoTo, f.beforeFy, f.fyToDate, f.fxOnCash].map((d) => d.toFixed(2));

const W = windowOf('2026-07-01', '2026-08-31', 7);

describe('only posted entries count: draft, pending and rejected never do', () => {
  const baseline = figuresOfEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS, GOLDEN_WINDOWS.julAug);

  for (const status of ['draft', 'pending_approval', 'rejected'] as EntryStatus[]) {
    it(`an entry that is ${status} changes no figure`, () => {
      const lines = [...lineFactsFromEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS), ...lineFactsFromEntries([GOLDEN_UNPOSTED_ENTRY], GOLDEN_ACCOUNTS, status)];
      const figures = figuresFromLines(lines, GOLDEN_WINDOWS.julAug);
      expect(figures.map((f) => [f.accountId, ...amounts(f), f.foreign?.toFixed(2) ?? null])).toEqual(baseline.map((f) => [f.accountId, ...amounts(f), f.foreign?.toFixed(2) ?? null]));
    });
  }

  it('the same entry once posted moves 5200 and 1100 by 9,999.00 in every window it falls in', () => {
    const lines = [...lineFactsFromEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS), ...lineFactsFromEntries([GOLDEN_UNPOSTED_ENTRY], GOLDEN_ACCOUNTS, 'posted')];
    const figures = figuresFromLines(lines, GOLDEN_WINDOWS.julAug);
    expect(find(figures, 'acc-5200').inPeriod.toFixed(2)).toBe('69999.00');
    expect(find(figures, 'acc-5200').uptoTo.toFixed(2)).toBe('69999.00');
    expect(find(figures, 'acc-5200').fyToDate.toFixed(2)).toBe('69999.00');
    expect(find(figures, 'acc-1100').inPeriod.toFixed(2)).toBe('485001.00');
  });

  it('a draft entry on its own gives no figures at all', () => {
    expect(figuresFromLines(lineFactsFromEntries([GOLDEN_UNPOSTED_ENTRY], GOLDEN_ACCOUNTS, 'draft'), W)).toEqual([]);
  });
});

describe('the windows are cut on the entry date', () => {
  const onDay = (entryId: string, date: string) => [
    fact({ entryId, accountId: 'a', date, debit: dec('10.00') }),
    fact({ entryId, accountId: 'b', date, credit: dec('10.00') }),
  ];

  it('the day before from is beforeFrom, from and to are inPeriod, the day after to is nowhere', () => {
    const a = (date: string) => find(figuresFromLines(onDay('e', date), W), 'a');
    expect(amounts(a('2026-06-30'))).toEqual(['10.00', '0.00', '10.00', '10.00', '0.00', '0.00']);
    expect(amounts(a('2026-07-01'))).toEqual(['0.00', '10.00', '10.00', '0.00', '10.00', '0.00']);
    expect(amounts(a('2026-08-31'))).toEqual(['0.00', '10.00', '10.00', '0.00', '10.00', '0.00']);
    expect(amounts(a('2026-09-01'))).toEqual(['0.00', '0.00', '0.00', '0.00', '0.00', '0.00']);
  });

  it('the finance year start decides beforeFy and fyToDate, independent of from', () => {
    const w = windowOf('2026-09-01', '2026-10-31', 7); // from is after fyStart
    const a = (date: string) => find(figuresFromLines(onDay('e', date), w), 'a');
    expect(amounts(a('2026-06-30'))).toEqual(['10.00', '0.00', '10.00', '10.00', '0.00', '0.00']);
    expect(amounts(a('2026-07-01'))).toEqual(['10.00', '0.00', '10.00', '0.00', '10.00', '0.00']);
    expect(amounts(a('2026-09-15'))).toEqual(['0.00', '10.00', '10.00', '0.00', '10.00', '0.00']);
  });

  it('debits and credits net, and a credit balance is negative', () => {
    const figures = figuresFromLines(onDay('e', '2026-07-10'), W);
    expect(find(figures, 'a').inPeriod.toFixed(2)).toBe('10.00');
    expect(find(figures, 'b').inPeriod.toFixed(2)).toBe('-10.00');
  });

  it('an account whose only line is after `to` still has a row, all zero', () => {
    const figures = figuresFromLines(onDay('e', '2026-12-01'), W);
    expect(figures.map((f) => f.accountId)).toEqual(['a', 'b']);
    expect(amounts(find(figures, 'a'))).toEqual(['0.00', '0.00', '0.00', '0.00', '0.00', '0.00']);
  });

  it('the rows come back ordered by account id', () => {
    const lines = ['z', 'm', 'a'].map((id) => fact({ entryId: 'e', accountId: id, date: '2026-07-10' }));
    expect(figuresFromLines(lines, W).map((f) => f.accountId)).toEqual(['a', 'm', 'z']);
  });
});

describe('fxOnCash: the part of inPeriod on cash accounts that belongs to a pure exchange entry', () => {
  const revaluation = (entryId: string, date: string, amount: string) => [
    fact({ entryId, accountId: 'cash', date, debit: dec(amount), isCash: true }),
    fact({ entryId, accountId: 'fx', date, credit: dec(amount), isFx: true }),
  ];

  it('counts a revaluation (cash and fx only) and its reversal (negative)', () => {
    const reversal = [
      fact({ entryId: 'r2', accountId: 'cash', date: '2026-08-01', credit: dec('2500.00'), isCash: true }),
      fact({ entryId: 'r2', accountId: 'fx', date: '2026-08-01', debit: dec('2500.00'), isFx: true }),
    ];
    const lines = [...revaluation('r1', '2026-07-31', '2500.00'), ...reversal];
    expect(find(figuresFromLines(lines, W), 'cash').fxOnCash.toFixed(2)).toBe('0.00');
    expect(find(figuresFromLines(lines, windowOf('2026-07-01', '2026-07-31', 7)), 'cash').fxOnCash.toFixed(2)).toBe('2500.00');
  });

  it('does not count an entry that has a third kind of line', () => {
    const lines = [
      fact({ entryId: 'x', accountId: 'cash', date: '2026-07-10', debit: dec('300.00'), isCash: true }),
      fact({ entryId: 'x', accountId: 'fx', date: '2026-07-10', credit: dec('100.00'), isFx: true }),
      fact({ entryId: 'x', accountId: 'rev', date: '2026-07-10', credit: dec('200.00') }),
    ];
    expect(find(figuresFromLines(lines, W), 'cash').fxOnCash.toFixed(2)).toBe('0.00');
  });

  it('does not count cash lines of an ordinary entry, or an entry with fx lines only', () => {
    const lines = [
      fact({ entryId: 'p', accountId: 'cash', date: '2026-07-10', debit: dec('50.00'), isCash: true }),
      fact({ entryId: 'p', accountId: 'rev', date: '2026-07-10', credit: dec('50.00') }),
      fact({ entryId: 'q', accountId: 'fx', date: '2026-07-11', debit: dec('5.00'), isFx: true }),
      fact({ entryId: 'q', accountId: 'rev', date: '2026-07-11', credit: dec('5.00') }),
    ];
    const figures = figuresFromLines(lines, W);
    expect(find(figures, 'cash').fxOnCash.toFixed(2)).toBe('0.00');
    expect(find(figures, 'fx').fxOnCash.toFixed(2)).toBe('0.00');
  });

  it('does not count a cash-to-cash transfer (no fx line)', () => {
    const lines = [
      fact({ entryId: 't', accountId: 'cash', date: '2026-07-10', debit: dec('50.00'), isCash: true }),
      fact({ entryId: 't', accountId: 'cash2', date: '2026-07-10', credit: dec('50.00'), isCash: true }),
    ];
    const figures = figuresFromLines(lines, W);
    expect(find(figures, 'cash').fxOnCash.toFixed(2)).toBe('0.00');
    expect(find(figures, 'cash2').fxOnCash.toFixed(2)).toBe('0.00');
  });

  it('counts only entries dated inside the window, and never an unposted one', () => {
    const lines = [
      ...revaluation('before', '2026-06-30', '100.00'),
      ...revaluation('after', '2026-09-01', '200.00'),
      ...revaluation('inside', '2026-07-31', '300.00'),
      ...revaluation('draft', '2026-07-31', '400.00').map((l) => ({ ...l, status: 'draft' as EntryStatus })),
    ];
    expect(find(figuresFromLines(lines, W), 'cash').fxOnCash.toFixed(2)).toBe('300.00');
  });

  it('the golden revaluations give 1110 an fxOnCash of 3,000.00 (G12 2,500.00 and G18 500.00) and 1100 none', () => {
    const figures = figuresOfEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS, GOLDEN_WINDOWS.julAug);
    expect(find(figures, 'acc-1110').fxOnCash.toFixed(2)).toBe('3000.00');
    expect(find(figures, 'acc-1100').fxOnCash.toFixed(2)).toBe('0.00');
    expect(find(figuresOfEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS, GOLDEN_WINDOWS.july), 'acc-1110').fxOnCash.toFixed(2)).toBe('2500.00');
  });
});

describe('foreign: USD accounts only', () => {
  const usd = (entryId: string, date: string, net: string) => fact({ entryId, accountId: 'usd', date, debit: dec('100.00'), foreignNet: dec(net), isUsd: true });

  it('is null for an account that is not in USD, and a sum for one that is', () => {
    const lines = [usd('e1', '2026-07-10', '1000.00'), fact({ entryId: 'e1', accountId: 'rev', date: '2026-07-10', credit: dec('100.00'), foreignNet: dec('1000.00') })];
    const figures = figuresFromLines(lines, W);
    expect(find(figures, 'rev').foreign).toBeNull();
    expect(find(figures, 'usd').foreign?.toFixed(2)).toBe('1000.00');
  });

  it('adds only lines dated up to `to`, and ignores PKR lines of the account (revaluations)', () => {
    const lines = [
      usd('e1', '2026-07-10', '1000.00'),
      usd('e2', '2026-08-31', '-250.00'),
      usd('e3', '2026-09-01', '999.00'),
      fact({ entryId: 'e4', accountId: 'usd', date: '2026-07-31', debit: dec('2500.00'), isUsd: true }),
    ];
    expect(find(figuresFromLines(lines, W), 'usd').foreign?.toFixed(2)).toBe('750.00');
  });

  it('a USD account with no USD line has a zero (not null) foreign balance', () => {
    const lines = [fact({ entryId: 'e4', accountId: 'usd', date: '2026-07-31', debit: dec('2500.00'), isUsd: true })];
    expect(find(figuresFromLines(lines, W), 'usd').foreign?.toFixed(2)).toBe('0.00');
  });

  it('the golden USD bank account holds USD 1,000.00', () => {
    expect(find(figuresOfEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS, GOLDEN_WINDOWS.julAug), 'acc-1110').foreign?.toFixed(2)).toBe('1000.00');
    expect(find(figuresOfEntries(GOLDEN_ENTRIES, GOLDEN_ACCOUNTS, GOLDEN_WINDOWS.julAug), 'acc-1100').foreign).toBeNull();
  });
});

describe('lineFactsFromEntries', () => {
  it('marks cash, exchange and USD accounts from the chart', () => {
    const facts = lineFactsFromEntries(GOLDEN_ENTRIES.filter((e) => e.id === 'G12'), GOLDEN_ACCOUNTS);
    expect(facts).toHaveLength(2);
    expect(facts[0]).toMatchObject({ accountId: 'acc-1110', isCash: true, isFx: false, isUsd: true, status: 'posted', date: '2026-07-31' });
    expect(facts[1]).toMatchObject({ accountId: 'acc-4900', isCash: false, isFx: true, isUsd: false });
  });

  it('gives a USD line the sign of its side', () => {
    const g4 = lineFactsFromEntries(GOLDEN_ENTRIES.filter((e) => e.id === 'G4'), GOLDEN_ACCOUNTS);
    expect(g4.map((l) => l.foreignNet?.toFixed(2))).toEqual(['1000.00', '-1000.00']);
  });

  it('refuses an account code that is not in the chart (the OCI reserve 3500 is not in the base chart)', () => {
    expect(() => lineFactsFromEntries([GOLDEN_OCI_ENTRY], GOLDEN_ACCOUNTS)).toThrow(/3500/);
    expect(() => lineFactsFromEntries([GOLDEN_OCI_ENTRY], GOLDEN_ACCOUNTS_WITH_OCI)).not.toThrow();
    expect(() => lineFactsFromEntries([{ id: 'T', date: '2026-07-01', source: 'manual', description: '', lines: [{ code: '9999', debit: '1.00' }] }], GOLDEN_ACCOUNTS)).toThrow(/9999/);
  });
});
