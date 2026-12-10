/**
 * Small text helpers for statement labels and notes (Module 10). Pure, no Nest and no database, and no Intl: the words are
 * written out, so the text is the same on every machine.
 *   dayLabel('2026-07-01')   = '1 Jul 2026'          (notes and check labels)
 *   monthLabel('2026-11')    = 'November 2026'       (warnings and notices)
 *   groupedAmount('1000')    = '1,000.00'            (notes such as 'USD 1,000.00')
 */
import { DAY_PATTERN, MONTH_PATTERN } from '../../common/pakistan-time';
import { round2, type DecimalInput } from '../../common/money';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** '2026-07-01' gives '1 Jul 2026' (the day is not zero-padded). Throws RangeError for anything that is not a day. */
export function dayLabel(day: string): string {
  if (!DAY_PATTERN.test(day)) throw new RangeError(`Not a day in the form YYYY-MM-DD: ${day}`);
  const [year, month, dayOfMonth] = day.split('-').map(Number);
  return `${dayOfMonth} ${SHORT_MONTHS[month - 1]} ${year}`;
}

/** '2026-11' gives 'November 2026'. Throws RangeError for anything that is not a month. */
export function monthLabel(month: string): string {
  if (!MONTH_PATTERN.test(month)) throw new RangeError(`Not a month in the form YYYY-MM: ${month}`);
  const [year, monthNumber] = month.split('-').map(Number);
  return `${LONG_MONTHS[monthNumber - 1]} ${year}`;
}

/** An amount with thousands separators and two decimals ('1234567.5' gives '1,234,567.50', '-1000' gives '-1,000.00'). */
export function groupedAmount(value: DecimalInput): string {
  const fixed = round2(value).toFixed(2);
  const negative = fixed.startsWith('-');
  const [whole, fraction] = (negative ? fixed.slice(1) : fixed).split('.');
  return `${negative ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction}`;
}
