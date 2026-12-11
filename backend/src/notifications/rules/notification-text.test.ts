import { describe, expect, it } from 'vitest';
import { BODY_MAX_CHARS, TITLE_MAX_CHARS, bodyText, clip, countWord, dayText, monthText, plainLine, titleText, weekdayDayText } from './notification-text';

describe('plainLine', () => {
  it('turns line breaks and tabs into one space and collapses runs of spaces', () => {
    expect(plainLine('first\r\nsecond\tthird   fourth')).toBe('first second third fourth');
    expect(plainLine('  padded  ')).toBe('padded');
    expect(plainLine('a\u2028b\u2029c')).toBe('a b c');
  });

  it('removes control characters, bidirectional overrides and zero-width marks', () => {
    expect(plainLine('a\u0000b\u001bc\u007fd\u0085e')).toBe('a b c d e');
    expect(plainLine('pay\u202eodt.exe')).toBe('payodt.exe');
    expect(plainLine('ad\u200bmin\u200e\u2066x\u2069\ufeff')).toBe('adminx');
  });

  it('does NOT escape markup: the text is stored as it was written', () => {
    expect(plainLine('<script>alert(1)</script> & "quotes" \'single\'')).toBe('<script>alert(1)</script> & "quotes" \'single\'');
    expect(plainLine('a &amp; b')).toBe('a &amp; b');
  });

  it('turns missing text into an empty string', () => {
    expect(plainLine(null)).toBe('');
    expect(plainLine(undefined)).toBe('');
    expect(plainLine('')).toBe('');
  });
});

describe('clip', () => {
  it('keeps short text and cuts long text with three dots, never longer than the limit', () => {
    expect(clip('short', 10)).toBe('short');
    expect(clip('exactly ten', 11)).toBe('exactly ten');
    expect(clip('abcdefghijkl', 10)).toBe('abcdefg...');
    expect(Array.from(clip('x'.repeat(500), 160))).toHaveLength(160);
  });

  it('counts code points, so an emoji is never cut in half', () => {
    const text = '😀'.repeat(200);
    const cut = clip(text, 160);
    expect(Array.from(cut)).toHaveLength(160);
    expect(cut.endsWith('...')).toBe(true);
    expect(cut.slice(0, -3)).toBe('😀'.repeat(157));
  });
});

describe('titleText and bodyText', () => {
  it('respect the database limits (title 1 to 160, body at most 500)', () => {
    expect(Array.from(titleText('t'.repeat(400))).length).toBe(TITLE_MAX_CHARS);
    expect(Array.from(bodyText('b'.repeat(900)) ?? '').length).toBe(BODY_MAX_CHARS);
  });

  it('never gives an empty title, and gives null for an empty body', () => {
    expect(titleText('')).toBe('Notification');
    expect(titleText('   \n ', 'Fallback')).toBe('Fallback');
    expect(bodyText('')).toBeNull();
    expect(bodyText('  \r\n ')).toBeNull();
    expect(bodyText(null)).toBeNull();
  });

  it('keep a hostile title as written (escaping is for the mail layout)', () => {
    const hostile = '<img src=x onerror=alert(1)>"><script>x()</script>';
    expect(titleText(hostile)).toBe(hostile);
    expect(bodyText(hostile)).toBe(hostile);
  });
});

describe('dayText', () => {
  it('writes a plain day without a leading zero', () => {
    expect(dayText('2027-01-12')).toBe('12 Jan 2027');
    expect(dayText('2026-11-05')).toBe('5 Nov 2026');
  });

  it('turns an instant into the Pakistan day (UTC+5)', () => {
    expect(dayText('2026-11-20T18:59:00.000Z')).toBe('20 Nov 2026');
    expect(dayText('2026-11-20T20:30:00.000Z')).toBe('21 Nov 2026');
    expect(dayText('2026-11-20T19:00:00.000Z')).toBe('21 Nov 2026');
    expect(dayText(new Date('2026-12-31T19:30:00.000Z'))).toBe('1 Jan 2027');
  });

  it('refuses anything that is not a day or an instant', () => {
    for (const bad of ['', 'tomorrow', '12/01/2027', '2026-13-01', '2026-11']) expect(() => dayText(bad), bad).toThrow(RangeError);
    expect(() => dayText(new Date('nope'))).toThrow(RangeError);
  });
});

describe('monthText and weekdayDayText', () => {
  it('write the full month name and the weekday', () => {
    expect(monthText('2026-11')).toBe('November 2026');
    expect(monthText('2027-01')).toBe('January 2027');
    expect(weekdayDayText('2026-11-24')).toBe('Tuesday 24 Nov 2026');
    expect(weekdayDayText('2026-11-22')).toBe('Sunday 22 Nov 2026');
  });

  it('refuse a bad month or day', () => {
    for (const bad of ['', '2026-13', '2026-1', '2026-11-01']) expect(() => monthText(bad), bad).toThrow(RangeError);
    expect(() => weekdayDayText('2026-11')).toThrow(RangeError);
  });
});

describe('countWord', () => {
  it('uses the singular for one and the plural otherwise', () => {
    expect(countWord(1, 'leave request')).toBe('1 leave request');
    expect(countWord(3, 'leave request')).toBe('3 leave requests');
    expect(countWord(0, 'task')).toBe('0 tasks');
    expect(countWord(2, 'entry', 'entries')).toBe('2 entries');
  });
});
