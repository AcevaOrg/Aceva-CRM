import { describe, expect, it } from 'vitest';
import { dayLabel, groupedAmount, monthLabel } from './statement-labels';

describe('dayLabel', () => {
  it('writes the day without a leading zero and the month in three letters', () => {
    expect(dayLabel('2026-07-01')).toBe('1 Jul 2026');
    expect(dayLabel('2026-08-31')).toBe('31 Aug 2026');
    expect(dayLabel('2027-01-12')).toBe('12 Jan 2027');
    expect(dayLabel('2025-07-01')).toBe('1 Jul 2025');
  });

  it('names every month', () => {
    const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    names.forEach((name, i) => expect(dayLabel(`2026-${String(i + 1).padStart(2, '0')}-05`)).toBe(`5 ${name} 2026`));
  });

  it('refuses anything that is not a day', () => {
    for (const bad of ['', '2026-7-1', '2026-13-01', '2026-00-10', '2026-07-32', '01/07/2026', '2026-07']) expect(() => dayLabel(bad), bad).toThrow(RangeError);
  });
});

describe('monthLabel', () => {
  it('writes the full month name and the year', () => {
    expect(monthLabel('2026-11')).toBe('November 2026');
    expect(monthLabel('2026-01')).toBe('January 2026');
    expect(monthLabel('2027-06')).toBe('June 2027');
  });

  it('names every month', () => {
    const names = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    names.forEach((name, i) => expect(monthLabel(`2026-${String(i + 1).padStart(2, '0')}`)).toBe(`${name} 2026`));
  });

  it('refuses anything that is not a month', () => {
    for (const bad of ['', '2026-13', '2026-00', '2026-1', '2026-11-01', 'November']) expect(() => monthLabel(bad), bad).toThrow(RangeError);
  });
});

describe('groupedAmount', () => {
  it('adds thousands separators and two decimals', () => {
    expect(groupedAmount('1000')).toBe('1,000.00');
    expect(groupedAmount('1234567.5')).toBe('1,234,567.50');
    expect(groupedAmount('999.99')).toBe('999.99');
    expect(groupedAmount('0')).toBe('0.00');
    expect(groupedAmount(1000000)).toBe('1,000,000.00');
  });

  it('keeps the sign', () => {
    expect(groupedAmount('-1000')).toBe('-1,000.00');
    expect(groupedAmount('-7500.5')).toBe('-7,500.50');
    expect(groupedAmount('-0.4')).toBe('-0.40');
  });

  it('rounds half away from zero to the paisa', () => {
    expect(groupedAmount('1.005')).toBe('1.01');
    expect(groupedAmount('1.004')).toBe('1.00');
  });

  it('never prints a negative zero', () => {
    expect(groupedAmount('-0')).toBe('0.00');
    expect(groupedAmount('-0.001')).toBe('0.00');
  });
});
