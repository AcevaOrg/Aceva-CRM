/**
 * Plain-text helpers for bell notices and the mails built from them (Module 12). Pure, no Nest and no database, and no Intl:
 * the words are written out, so the text is the same on every machine.
 *
 * Notice text is stored as PLAIN TEXT, exactly as the person or the system wrote it. It is never HTML-escaped here: a screen escapes
 * it when it draws it, and the notice mails are plain text. What these helpers do is make a text safe for one line of a list: no line
 * breaks, no control or invisible characters, a fixed length.
 */
import { DAY_PATTERN, MONTH_PATTERN, pkDate } from '../../common/pakistan-time';

/** The database limits of `notifications.title` and `notifications.body` (characters, not bytes). */
export const TITLE_MAX_CHARS = 160;
export const BODY_MAX_CHARS = 500;

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Control characters (C0, DEL, C1) and the Unicode line and paragraph separators: each becomes a space. */
function isControlCode(code: number): boolean {
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;
}

/** Zero-width marks, bidirectional overrides and isolates, the invisible operators and the byte order mark: removed. */
function isInvisibleCode(code: number): boolean {
  return (code >= 0x200b && code <= 0x200f) || (code >= 0x202a && code <= 0x202e) || (code >= 0x2060 && code <= 0x2064) || (code >= 0x2066 && code <= 0x2069) || code === 0xfeff;
}

/**
 * One line of plain text: invisible and bidirectional control characters removed, every run of control characters (a line
 * break, a tab) turned into one space, runs of spaces collapsed, ends trimmed. Missing text gives an empty string. Markup is NOT
 * touched: "<b>x</b>" stays "<b>x</b>".
 */
export function plainLine(text: string | null | undefined): string {
  let out = '';
  for (const char of String(text ?? '')) {
    const code = char.codePointAt(0) ?? 0;
    if (isInvisibleCode(code)) continue;
    out += isControlCode(code) ? ' ' : char;
  }
  return out.replace(/ {2,}/g, ' ').trim();
}

/** At most `max` characters (counted as code points, like the database), ending in "..." when the text was cut. */
export function clip(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars.slice(0, Math.max(0, max - 3)).join('').trimEnd()}...`;
}

/** A notice title: one line, at most 160 characters, never empty (the database refuses an empty title). */
export function titleText(text: string | null | undefined, fallback = 'Notification'): string {
  return clip(plainLine(text), TITLE_MAX_CHARS) || fallback;
}

/** A notice body: one line, at most 500 characters, or null when there is nothing to say. */
export function bodyText(text: string | null | undefined): string | null {
  return clip(plainLine(text), BODY_MAX_CHARS) || null;
}

/**
 * A day for people, in Pakistan time: "2027-01-12" gives "12 Jan 2027"; an instant (an ISO date and time, or a Date) gives the
 * Pakistan day it falls on. Throws RangeError for anything else, so a malformed payload is reported by the caller, not printed.
 */
export function dayText(value: string | Date): string {
  let day: string;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new RangeError('Not a valid date');
    day = pkDate(value);
  } else if (DAY_PATTERN.test(value)) {
    day = value;
  } else {
    const instant = new Date(value);
    if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(instant.getTime())) throw new RangeError(`Not a day or a date and time: ${value}`);
    day = pkDate(instant);
  }
  const [year, month, dayOfMonth] = day.split('-').map(Number);
  return `${dayOfMonth} ${SHORT_MONTHS[month - 1]} ${year}`;
}

/** "2026-11" gives "November 2026". Throws RangeError for anything that is not a month. */
export function monthText(month: string): string {
  if (!MONTH_PATTERN.test(month)) throw new RangeError(`Not a month in the form YYYY-MM: ${month}`);
  const [year, monthNumber] = month.split('-').map(Number);
  return `${LONG_MONTHS[monthNumber - 1]} ${year}`;
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "2026-11-24" gives "Tuesday 24 Nov 2026" (used in the daily summary heading). */
export function weekdayDayText(day: string): string {
  if (!DAY_PATTERN.test(day)) throw new RangeError(`Not a day in the form YYYY-MM-DD: ${day}`);
  const weekday = WEEKDAYS[new Date(`${day}T00:00:00.000Z`).getUTCDay()];
  return `${weekday} ${dayText(day)}`;
}

/** "1 leave request", "3 leave requests". */
export function countWord(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
