import { describe, expect, it } from 'vitest';
import { financialStatementQuerySchema } from '@aceva/contracts';
import { isRealDay, rangeProblem } from './statement-range';

describe('isRealDay', () => {
  it.each(['2026-08-31', '2024-02-29', '2026-01-01', '2026-12-31'])('%s is a real day', (day) => {
    expect(isRealDay(day)).toBe(true);
  });
  it.each(['2026-02-30', '2025-02-29', '2026-13-01', '2026-00-10', '2026-8-1', '20260831', '', 'today', '2026-08-31T00:00:00Z', '2026-08-31 '])('%j is not', (day) => {
    expect(isRealDay(day)).toBe(false);
  });
});

describe('rangeProblem', () => {
  it('accepts a day, a month, a finance year and ten years', () => {
    expect(rangeProblem('2026-08-31', '2026-08-31')).toBeNull();
    expect(rangeProblem('2026-07-01', '2026-08-31')).toBeNull();
    expect(rangeProblem('2026-07-01', '2027-06-30')).toBeNull();
    expect(rangeProblem('2016-01-01', '2026-01-01')).toBeNull(); // 3,653 days (three leap years)
  });

  it('refuses a range that ends before it starts', () => {
    expect(rangeProblem('2026-08-31', '2026-07-01')).toBe('The range ends before it starts');
  });

  it('accepts exactly 3,660 days and refuses one more', () => {
    expect(rangeProblem('2016-01-01', '2026-01-08')).toBeNull(); // 3,660 days after 2016-01-01
    expect(rangeProblem('2016-01-01', '2026-01-09')).toBe('The range is longer than 3660 days');
    expect(rangeProblem('2000-01-01', '2026-01-01')).toBe('The range is longer than 3660 days');
  });

  it('refuses a day that does not exist', () => {
    expect(rangeProblem('2026-02-30', '2026-03-31')).toBe('Dates must be real days like 2026-08-31');
    expect(rangeProblem('2026-02-01', '2026-02-31')).toBe('Dates must be real days like 2026-08-31');
  });

  it('agrees with the contract schema on the same ranges', () => {
    const cases: Array<[string, string]> = [
      ['2026-07-01', '2026-08-31'],
      ['2026-08-31', '2026-07-01'],
      ['2016-01-01', '2026-01-08'],
      ['2016-01-01', '2026-01-09'],
      ['2026-08-31', '2026-08-31'],
    ];
    for (const [from, to] of cases) {
      const schemaOk = financialStatementQuerySchema.safeParse({ from, to }).success;
      expect([from, to, schemaOk]).toEqual([from, to, rangeProblem(from, to) === null]);
    }
  });
});
