import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { companyDay, companyDayRange, companyMonth, companyMonthRange, setCompanyDayFrom } from './pakistan-time';

const at = (iso: string) => new Date(iso);
const HOUR = 3_600_000;

describe('company day with COMPANY_DAY_FROM = 2026-12-12', () => {
  beforeEach(() => setCompanyDayFrom('2026-12-12'));
  afterEach(() => setCompanyDayFrom(null));

  it('days before FROM are midnight to midnight', () => {
    const r = companyDayRange('2026-12-11');
    expect(r.start.getTime()).toBe(at('2026-12-11T00:00:00+05:00').getTime());
    expect(r.end.getTime()).toBe(at('2026-12-12T00:00:00+05:00').getTime());
  });

  it('the FROM day runs midnight to 02:00 next morning (26 hours)', () => {
    const r = companyDayRange('2026-12-12');
    expect(r.start.getTime()).toBe(at('2026-12-12T00:00:00+05:00').getTime());
    expect(r.end.getTime()).toBe(at('2026-12-13T02:00:00+05:00').getTime());
    expect((r.end.getTime() - r.start.getTime()) / HOUR).toBe(26);
  });

  it('days after FROM are 02:00 to 02:00', () => {
    const r = companyDayRange('2026-12-13');
    expect(r.start.getTime()).toBe(at('2026-12-13T02:00:00+05:00').getTime());
    expect(r.end.getTime()).toBe(at('2026-12-14T02:00:00+05:00').getTime());
  });

  it.each([
    ['2026-12-11T01:30:00+05:00', '2026-12-11'],
    ['2026-12-11T23:59:59+05:00', '2026-12-11'],
    ['2026-12-12T00:00:00+05:00', '2026-12-12'],
    ['2026-12-12T01:30:00+05:00', '2026-12-12'],
    ['2026-12-12T23:00:00+05:00', '2026-12-12'],
    ['2026-12-13T01:30:00+05:00', '2026-12-12'],
    ['2026-12-13T01:59:59.999+05:00', '2026-12-12'],
    ['2026-12-13T02:00:00+05:00', '2026-12-13'],
    ['2026-12-14T01:30:00+05:00', '2026-12-13'],
    ['2026-12-14T02:00:00+05:00', '2026-12-14'],
  ])('companyDay(%s) = %s', (iso, day) => {
    expect(companyDay(at(iso))).toBe(day);
  });

  it('ranges are contiguous across the switch: no gap, no overlap', () => {
    const days = ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15'];
    for (let i = 1; i < days.length; i++) {
      expect(companyDayRange(days[i]).start.getTime()).toBe(companyDayRange(days[i - 1]).end.getTime());
    }
  });

  it('every range edge belongs to its own day (start in, end-1ms in, end out)', () => {
    for (const day of ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14']) {
      const r = companyDayRange(day);
      expect(companyDay(r.start)).toBe(day);
      expect(companyDay(new Date(r.end.getTime() - 1))).toBe(day);
      expect(companyDay(r.end)).not.toBe(day);
    }
  });

  it('companyMonthRange("2026-12") starts at midnight 1 Dec and ends at 02:00 1 Jan', () => {
    const r = companyMonthRange('2026-12');
    expect(r.start.getTime()).toBe(at('2026-12-01T00:00:00+05:00').getTime());
    expect(r.end.getTime()).toBe(at('2027-01-01T02:00:00+05:00').getTime());
  });

  it('companyMonthRange("2026-11") is plain calendar time and meets December without a gap', () => {
    const nov = companyMonthRange('2026-11');
    expect(nov.start.getTime()).toBe(at('2026-11-01T00:00:00+05:00').getTime());
    expect(nov.end.getTime()).toBe(at('2026-12-01T00:00:00+05:00').getTime());
    expect(companyMonthRange('2026-12').start.getTime()).toBe(nov.end.getTime());
  });

  it('a month before FROM is untouched; companyMonth follows companyDay', () => {
    expect(companyMonth(at('2026-12-01T00:30:00+05:00'))).toBe('2026-12');
    expect(companyMonth(at('2027-01-01T01:30:00+05:00'))).toBe('2026-12');
    expect(companyMonth(at('2027-01-01T02:00:00+05:00'))).toBe('2027-01');
  });

  it('FROM on the 1st of a month: that month starts at midnight and the previous month ends at midnight', () => {
    setCompanyDayFrom('2027-01-01');
    expect(companyMonthRange('2027-01').start.getTime()).toBe(at('2027-01-01T00:00:00+05:00').getTime());
    expect(companyMonthRange('2026-12').end.getTime()).toBe(at('2027-01-01T00:00:00+05:00').getTime());
    expect(companyMonthRange('2027-01').end.getTime()).toBe(at('2027-02-01T02:00:00+05:00').getTime());
  });

  it('resetting to null restores plain 02:00 days', () => {
    setCompanyDayFrom(null);
    expect(companyDayRange('2026-12-11').start.getTime()).toBe(at('2026-12-11T02:00:00+05:00').getTime());
    expect(companyDay(at('2026-12-12T01:30:00+05:00'))).toBe('2026-12-11');
  });
});
