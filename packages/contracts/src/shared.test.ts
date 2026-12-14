import { describe, expect, it } from 'vitest';
import {
  COMPANY_DAY_CHANGES_AT_HOUR,
  PAKISTAN_UTC_OFFSET_MS,
  companyDayEnd,
  companyDayOf,
  companyDayStart,
  companyMonthOf,
  pakistanCalendarDay,
} from './shared';

const pk = (iso: string) => new Date(iso);

describe('Pakistan constants', () => {
  it('is UTC+5 and the company day changes at 2 AM', () => {
    expect(PAKISTAN_UTC_OFFSET_MS).toBe(5 * 3_600_000);
    expect(COMPANY_DAY_CHANGES_AT_HOUR).toBe(2);
  });
});

describe('companyDayOf', () => {
  it.each([
    ['2026-12-11T01:59:59.999+05:00', '2026-12-10'],
    ['2026-12-11T02:00:00+05:00', '2026-12-11'],
    ['2026-12-10T19:00:00+05:00', '2026-12-10'],
    ['2026-12-10T23:59:00+05:00', '2026-12-10'],
    ['2026-12-11T00:00:00+05:00', '2026-12-10'],
    ['2027-01-01T01:30:00+05:00', '2026-12-31'],
  ])('%s -> %s', (iso, day) => {
    expect(companyDayOf(pk(iso))).toBe(day);
  });
  it('accepts a number as well as a Date', () => {
    const t = pk('2026-12-11T01:00:00+05:00').getTime();
    expect(companyDayOf(t)).toBe('2026-12-10');
    expect(companyDayOf(t)).toBe(companyDayOf(new Date(t)));
  });
});

describe('companyMonthOf', () => {
  it('1:30 AM on 1 Jan is still December', () => {
    expect(companyMonthOf(pk('2027-01-01T01:30:00+05:00'))).toBe('2026-12');
  });
  it('2:00 AM on 1 Jan is January', () => {
    expect(companyMonthOf(pk('2027-01-01T02:00:00+05:00'))).toBe('2027-01');
  });
});

describe('pakistanCalendarDay', () => {
  it.each([
    ['2026-12-11T01:00:00+05:00', '2026-12-11'],
    ['2026-12-11T00:00:00+05:00', '2026-12-11'],
    ['2026-12-10T23:59:00+05:00', '2026-12-10'],
  ])('%s -> %s', (iso, day) => {
    expect(pakistanCalendarDay(pk(iso))).toBe(day);
  });
  it('differs from the company day only between midnight and 2 AM', () => {
    const base = pk('2026-12-11T00:00:00+05:00').getTime();
    for (let m = -240; m <= 480; m += 15) {
      const t = base + m * 60_000;
      const inGap = m >= 0 && m < 120;
      expect(pakistanCalendarDay(t) !== companyDayOf(t)).toBe(inGap);
    }
  });
});

describe('companyDayStart / companyDayEnd', () => {
  it('start and end are 2 AM Pakistan time', () => {
    expect(companyDayStart('2026-12-10').getTime()).toBe(pk('2026-12-10T02:00:00+05:00').getTime());
    expect(companyDayEnd('2026-12-10').getTime()).toBe(pk('2026-12-11T02:00:00+05:00').getTime());
  });
  it('round-trips through companyDayOf', () => {
    const day = '2026-12-10';
    expect(companyDayOf(companyDayStart(day))).toBe(day);
    expect(companyDayOf(companyDayEnd(day).getTime() - 1)).toBe(day);
    expect(companyDayOf(companyDayEnd(day))).toBe('2026-12-11');
    expect(companyDayOf(companyDayStart(day).getTime() - 1)).toBe('2026-12-09');
  });
  it('crosses month and year ends', () => {
    expect(companyDayEnd('2026-12-31').getTime()).toBe(pk('2027-01-01T02:00:00+05:00').getTime());
    expect(companyDayEnd('2028-02-29').getTime()).toBe(pk('2028-03-01T02:00:00+05:00').getTime());
  });
});
