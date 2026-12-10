import { describe, expect, it } from 'vitest';
import { addDays, daysBetween } from './pakistan-time';
import { datePresets, financeYearOf } from './finance-year';

describe('financeYearOf', () => {
  it.each([
    // [day, start month, from, to]
    ['2026-11-19', 7, '2026-07-01', '2027-06-30'],
    ['2026-06-30', 7, '2025-07-01', '2026-06-30'],
    ['2026-07-01', 7, '2026-07-01', '2027-06-30'],
    ['2027-06-30', 7, '2026-07-01', '2027-06-30'],
    ['2026-12-31', 7, '2026-07-01', '2027-06-30'],
    ['2027-01-01', 7, '2026-07-01', '2027-06-30'],
    ['2026-01-15', 1, '2026-01-01', '2026-12-31'],
    ['2026-12-31', 1, '2026-01-01', '2026-12-31'],
    ['2027-03-01', 4, '2026-04-01', '2027-03-31'],
    ['2026-04-01', 4, '2026-04-01', '2027-03-31'],
    ['2026-12-01', 12, '2026-12-01', '2027-11-30'],
    ['2026-11-30', 12, '2025-12-01', '2026-11-30'],
  ] as const)('%s with start month %i is %s to %s', (day, startMonth, from, to) => {
    expect(financeYearOf(day, startMonth)).toEqual({ from, to });
  });

  it('knows a leap year: the last day of a finance year can be 29 February', () => {
    expect(financeYearOf('2027-03-01', 3)).toEqual({ from: '2027-03-01', to: '2028-02-29' });
    expect(financeYearOf('2028-02-29', 3)).toEqual({ from: '2027-03-01', to: '2028-02-29' });
    expect(financeYearOf('2027-02-28', 3)).toEqual({ from: '2026-03-01', to: '2027-02-28' });
    expect(financeYearOf('2028-02-29', 7)).toEqual({ from: '2027-07-01', to: '2028-06-30' });
    expect(financeYearOf('2028-02-29', 1)).toEqual({ from: '2028-01-01', to: '2028-12-31' });
  });

  it('every day of a leap year lies in its own finance year, and finance years follow each other without a gap', () => {
    for (let startMonth = 1; startMonth <= 12; startMonth++) {
      for (const day of daysBetween('2027-12-30', '2029-01-02')) {
        const fy = financeYearOf(day, startMonth);
        expect(fy.from <= day && day <= fy.to).toBe(true);
        expect(fy.from.slice(8)).toBe('01');
        expect(Number(fy.from.slice(5, 7))).toBe(startMonth);
        // the day after the last day starts the next finance year; the day before the first day ends the one before
        expect(financeYearOf(addDays(fy.to, 1), startMonth).from).toBe(addDays(fy.to, 1));
        expect(financeYearOf(addDays(fy.from, -1), startMonth).to).toBe(addDays(fy.from, -1));
      }
    }
  });

  it('refuses a day that is not a real calendar day', () => {
    for (const bad of ['2026-02-30', '2027-02-29', '2026-13-01', '2026-00-10', '2026-04-31', '26-01-01', '2026-1-1', 'today', '']) {
      expect(() => financeYearOf(bad, 7), bad).toThrow(RangeError);
    }
    expect(() => financeYearOf('2028-02-29', 7)).not.toThrow();
  });

  it('refuses a start month outside 1 to 12', () => {
    for (const bad of [0, 13, -1, 6.5, Number.NaN]) {
      expect(() => financeYearOf('2026-11-19', bad), String(bad)).toThrow(RangeError);
    }
  });
});

describe('datePresets', () => {
  it('on 2026-11-19 with the July start', () => {
    expect(datePresets('2026-11-19', 7)).toEqual({
      thisMonth: { from: '2026-11-01', to: '2026-11-19' },
      lastMonth: { from: '2026-10-01', to: '2026-10-31' },
      thisQuarter: { from: '2026-10-01', to: '2026-11-19' },
      financeYearToDate: { from: '2026-07-01', to: '2026-11-19' },
      last12Months: { from: '2025-12-01', to: '2026-11-19' },
    });
  });

  it('on the first day of the finance year', () => {
    expect(datePresets('2026-07-01', 7)).toEqual({
      thisMonth: { from: '2026-07-01', to: '2026-07-01' },
      lastMonth: { from: '2026-06-01', to: '2026-06-30' },
      thisQuarter: { from: '2026-07-01', to: '2026-07-01' },
      financeYearToDate: { from: '2026-07-01', to: '2026-07-01' },
      last12Months: { from: '2025-08-01', to: '2026-07-01' },
    });
  });

  it('on the last day of the finance year the quarter is the fourth and the year to date is the whole year', () => {
    expect(datePresets('2026-06-30', 7)).toEqual({
      thisMonth: { from: '2026-06-01', to: '2026-06-30' },
      lastMonth: { from: '2026-05-01', to: '2026-05-31' },
      thisQuarter: { from: '2026-04-01', to: '2026-06-30' },
      financeYearToDate: { from: '2025-07-01', to: '2026-06-30' },
      last12Months: { from: '2025-07-01', to: '2026-06-30' },
    });
  });

  it('across the new year (July start): last month is December, the third quarter starts in January', () => {
    expect(datePresets('2027-01-05', 7)).toEqual({
      thisMonth: { from: '2027-01-01', to: '2027-01-05' },
      lastMonth: { from: '2026-12-01', to: '2026-12-31' },
      thisQuarter: { from: '2027-01-01', to: '2027-01-05' },
      financeYearToDate: { from: '2026-07-01', to: '2027-01-05' },
      last12Months: { from: '2026-02-01', to: '2027-01-05' },
    });
    expect(datePresets('2027-01-01', 7).lastMonth).toEqual({ from: '2026-12-01', to: '2026-12-31' });
  });

  it('with a January start the finance year is the calendar year', () => {
    expect(datePresets('2026-11-19', 1)).toEqual({
      thisMonth: { from: '2026-11-01', to: '2026-11-19' },
      lastMonth: { from: '2026-10-01', to: '2026-10-31' },
      thisQuarter: { from: '2026-10-01', to: '2026-11-19' },
      financeYearToDate: { from: '2026-01-01', to: '2026-11-19' },
      last12Months: { from: '2025-12-01', to: '2026-11-19' },
    });
    expect(datePresets('2026-01-31', 1)).toEqual({
      thisMonth: { from: '2026-01-01', to: '2026-01-31' },
      lastMonth: { from: '2025-12-01', to: '2025-12-31' },
      thisQuarter: { from: '2026-01-01', to: '2026-01-31' },
      financeYearToDate: { from: '2026-01-01', to: '2026-01-31' },
      last12Months: { from: '2025-02-01', to: '2026-01-31' },
    });
  });

  it('the quarter follows the finance year, not the calendar: February start gives a quarter from 1 November', () => {
    expect(datePresets('2026-11-19', 2).thisQuarter).toEqual({ from: '2026-11-01', to: '2026-11-19' });
    expect(datePresets('2026-10-31', 2).thisQuarter).toEqual({ from: '2026-08-01', to: '2026-10-31' });
    expect(datePresets('2026-05-10', 4).thisQuarter).toEqual({ from: '2026-04-01', to: '2026-05-10' });
  });

  it('knows a leap year: last month is February with 29 days only in 2028', () => {
    expect(datePresets('2028-03-10', 7).lastMonth).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(datePresets('2027-03-10', 7).lastMonth).toEqual({ from: '2027-02-01', to: '2027-02-28' });
    const leapDay = datePresets('2028-02-29', 7);
    expect(leapDay.thisMonth).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(leapDay.last12Months).toEqual({ from: '2027-03-01', to: '2028-02-29' });
    expect(leapDay.financeYearToDate).toEqual({ from: '2027-07-01', to: '2028-02-29' });
  });

  it('last 12 months is twelve calendar months: it starts on the first day of the same month number a year earlier, plus one month', () => {
    const { last12Months } = datePresets('2026-11-19', 7);
    expect(last12Months.from).toBe('2025-12-01');
    expect(datePresets('2026-01-01', 7).last12Months.from).toBe('2025-02-01');
    expect(datePresets('2026-12-31', 7).last12Months.from).toBe('2026-01-01');
  });

  it('holds for every day of a leap year and every start month', () => {
    for (let startMonth = 1; startMonth <= 12; startMonth++) {
      for (const day of daysBetween('2028-01-01', '2028-12-31')) {
        const p = datePresets(day, startMonth);
        const fy = financeYearOf(day, startMonth);
        for (const range of Object.values(p)) {
          expect(range.from <= range.to).toBe(true);
          expect(range.from.slice(8)).toBe('01');
        }
        // everything except last month ends today
        expect([p.thisMonth.to, p.thisQuarter.to, p.financeYearToDate.to, p.last12Months.to]).toEqual([day, day, day, day]);
        // nested: this month is inside this quarter, which is inside the year to date; the last twelve months contain this month
        expect(p.thisQuarter.from <= p.thisMonth.from).toBe(true);
        expect(p.financeYearToDate.from <= p.thisQuarter.from).toBe(true);
        expect(p.last12Months.from <= p.thisMonth.from).toBe(true);
        expect(p.financeYearToDate).toEqual({ from: fy.from, to: day });
        // the quarter starts a multiple of three months after the start of the finance year
        const monthsAfter = (Number(p.thisQuarter.from.slice(0, 4)) - Number(fy.from.slice(0, 4))) * 12 + Number(p.thisQuarter.from.slice(5, 7)) - startMonth;
        expect(monthsAfter % 3).toBe(0);
        expect(day <= fy.to).toBe(true);
        // last month is the full month before this one
        expect(addDays(p.lastMonth.to, 1)).toBe(p.thisMonth.from);
      }
    }
  });

  it('refuses a bad day or a bad start month', () => {
    expect(() => datePresets('2026-02-30', 7)).toThrow(RangeError);
    expect(() => datePresets('2026-11-19', 13)).toThrow(RangeError);
    expect(() => datePresets('2026-11-19', 0)).toThrow(RangeError);
  });
});
