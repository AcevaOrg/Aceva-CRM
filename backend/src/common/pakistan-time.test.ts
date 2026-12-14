import { describe, expect, it } from 'vitest';
import { companyDay, companyDayRange, companyMonth, companyMonthRange, pkDate } from './pakistan-time';

const at = (iso: string) => new Date(iso);

describe('companyDay', () => {
  it.each([
    ['2026-12-11T01:59:59.999+05:00', '2026-12-10'],
    ['2026-12-11T02:00:00+05:00', '2026-12-11'],
    ['2026-12-10T19:00:00+05:00', '2026-12-10'],
    ['2026-12-10T23:59:00+05:00', '2026-12-10'],
    ['2027-01-01T01:30:00+05:00', '2026-12-31'],
  ])('%s -> %s', (iso, day) => {
    expect(companyDay(at(iso))).toBe(day);
  });
});

describe('companyMonth', () => {
  it('stays December until 2 AM on 1 January', () => {
    expect(companyMonth(at('2027-01-01T01:30:00+05:00'))).toBe('2026-12');
    expect(companyMonth(at('2027-01-01T02:00:00+05:00'))).toBe('2027-01');
  });
});

describe('pkDate (calendar day)', () => {
  it.each([
    ['2026-12-11T01:00:00+05:00', '2026-12-11'],
    ['2026-12-11T00:00:00+05:00', '2026-12-11'],
    ['2026-12-10T23:59:00+05:00', '2026-12-10'],
  ])('%s -> %s', (iso, day) => {
    expect(pkDate(at(iso))).toBe(day);
  });
  it('differs from companyDay at 1 AM only', () => {
    expect(pkDate(at('2026-12-11T01:00:00+05:00'))).not.toBe(companyDay(at('2026-12-11T01:00:00+05:00')));
    expect(pkDate(at('2026-12-11T03:00:00+05:00'))).toBe(companyDay(at('2026-12-11T03:00:00+05:00')));
    expect(pkDate(at('2026-12-10T23:00:00+05:00'))).toBe(companyDay(at('2026-12-10T23:00:00+05:00')));
  });
});

describe('companyDayRange', () => {
  const r = companyDayRange('2026-12-10');
  it('is 2 AM to 2 AM Pakistan time', () => {
    expect(r.start.getTime()).toBe(at('2026-12-10T02:00:00+05:00').getTime());
    expect(r.end.getTime()).toBe(at('2026-12-11T02:00:00+05:00').getTime());
  });
  it('contains exactly the day: start and end-1ms in, end out', () => {
    expect(companyDay(r.start)).toBe('2026-12-10');
    expect(companyDay(new Date(r.end.getTime() - 1))).toBe('2026-12-10');
    expect(companyDay(r.end)).toBe('2026-12-11');
  });
});

describe('companyMonthRange', () => {
  it('December 2026', () => {
    const r = companyMonthRange('2026-12');
    expect(r.start.getTime()).toBe(at('2026-12-01T02:00:00+05:00').getTime());
    expect(r.end.getTime()).toBe(at('2027-01-01T02:00:00+05:00').getTime());
  });
  it('February 2028 (leap year) ends at 1 March 2 AM', () => {
    const r = companyMonthRange('2028-02');
    expect(r.start.getTime()).toBe(at('2028-02-01T02:00:00+05:00').getTime());
    expect(r.end.getTime()).toBe(at('2028-03-01T02:00:00+05:00').getTime());
  });
  it('February 2027 (non-leap) is 28 days', () => {
    const r = companyMonthRange('2027-02');
    expect((r.end.getTime() - r.start.getTime()) / 86_400_000).toBe(28);
  });
  it('edges belong to the right month', () => {
    const r = companyMonthRange('2026-12');
    expect(companyMonth(r.start)).toBe('2026-12');
    expect(companyMonth(new Date(r.end.getTime() - 1))).toBe('2026-12');
    expect(companyMonth(r.end)).toBe('2027-01');
  });
});
