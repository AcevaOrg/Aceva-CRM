/**
 * Exact money math for the totals bar of the spreadsheet (Module 11, design 4.1).
 *
 * Money is a decimal STRING with at most two decimals ("1250.5", "-12500.00"). Every function here works on whole paisa
 * (a BigInt: 1250.50 is 125050n), never on a float, so the server, the browser and the tests give the same answer to the
 * paisa. Floats do not: 0.1 + 0.2 is 0.30000000000000004, and a sum of 6 or 7 figure amounts drifts after a few thousand rows.
 *
 * This file has NO imports on purpose. The website cannot import run-time code from `@aceva/contracts` (every import there is
 * `import type`), so the frontend keeps a copy of this file (`frontend/src/features/analysis/money-math.ts`) and runs the same
 * `MONEY_MATH_VECTORS` against it. Copy the whole file and the constant, change nothing, and both sides agree.
 *
 * What counts as a value in a list: a ledger line has a debit OR a credit and the other side is "0.00". So `count`, `avg`, `min`
 * and `max` look at the NON-ZERO values only (design 4.1); `sum` sees everything (zeros add nothing).
 *
 * Bad input is a bug in the caller, not a business case: every function throws a RangeError for text that is not an amount.
 */

/** The five functions of the totals bar, in the order the screen offers them. */
export const MONEY_AGG_FNS = ['sum', 'avg', 'count', 'min', 'max'] as const;
export type AggFn = (typeof MONEY_AGG_FNS)[number];

/** Optional minus, digits, then nothing or a dot with one or two decimals. No plus sign, no commas, no spaces, no exponent. */
const MONEY_TEXT = /^(-?)(\d+)(?:\.(\d{1,2}))?$/;

function describe(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}...` : value) : `a ${value === null ? 'null' : typeof value}`;
}

/**
 * "1250.5" gives 125050n, "-0.05" gives -5n, "-0.00" gives 0n. Accepts an optional "-", digits, and 0 to 2 decimals. Thousands
 * commas are NOT accepted (the API never sends them), nor "+5", ".5", "5.", spaces or an exponent: all throw a RangeError.
 */
export function toPaisa(value: string): bigint {
  const m = typeof value === 'string' ? MONEY_TEXT.exec(value) : null;
  if (!m) throw new RangeError(`Not an amount with at most 2 decimals: ${describe(value)}`);
  const paisa = BigInt(m[2] + (m[3] ?? '').padEnd(2, '0'));
  return m[1] === '-' ? -paisa : paisa;
}

/** Back to text with exactly two decimals; the minus sign is kept and a zero never prints as "-0.00". 125050n gives "1250.50". */
export function fromPaisa(paisa: bigint): string {
  if (typeof paisa !== 'bigint') throw new RangeError(`Paisa must be a BigInt, not ${describe(paisa)}`);
  const negative = paisa < 0n;
  const abs = negative ? -paisa : paisa;
  const text = `${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  return negative ? `-${text}` : text;
}

/** Every value as paisa, zeros left out. Also the place where malformed text throws, whatever the function. */
function nonZeroPaisa(list: readonly string[]): bigint[] {
  return list.map(toPaisa).filter((p) => p !== 0n);
}

/** The exact sum, "0.00" for an empty list. */
export function sumMoney(list: readonly string[]): string {
  let total = 0n;
  for (const value of list) total += toPaisa(value);
  return fromPaisa(total);
}

/** How many NON-ZERO values there are. */
export function countMoney(list: readonly string[]): number {
  return nonZeroPaisa(list).length;
}

/**
 * The sum divided by the number of non-zero values, rounded to the paisa with halves going AWAY from zero (0.015 gives 0.02 and
 * -0.015 gives -0.02). `null` when there is no non-zero value. Two values that cancel ("50.00" and "-50.00") have an average of
 * "0.00", not null: they are values.
 */
export function avgMoney(list: readonly string[]): string | null {
  const values = nonZeroPaisa(list);
  if (values.length === 0) return null;
  let sum = 0n;
  for (const p of values) sum += p;
  const n = BigInt(values.length);
  const abs = sum < 0n ? -sum : sum;
  let rounded = abs / n;
  if ((abs % n) * 2n >= n) rounded += 1n;
  return fromPaisa(sum < 0n ? -rounded : rounded);
}

/** The smallest non-zero value, `null` when there is none. */
export function minMoney(list: readonly string[]): string | null {
  const values = nonZeroPaisa(list);
  if (values.length === 0) return null;
  let best = values[0]!;
  for (const p of values) if (p < best) best = p;
  return fromPaisa(best);
}

/** The largest non-zero value, `null` when there is none. */
export function maxMoney(list: readonly string[]): string | null {
  const values = nonZeroPaisa(list);
  if (values.length === 0) return null;
  let best = values[0]!;
  for (const p of values) if (p > best) best = p;
  return fromPaisa(best);
}

/**
 * One function of the totals bar. Sum of an empty list is "0.00" and its count is "0"; avg, min and max of a list with no non-zero
 * value are `null` (the screen shows an em dash). A count comes back as plain digits ("6") so every function has one result type.
 */
export function aggregate(list: readonly string[], fn: AggFn): string | null {
  switch (fn) {
    case 'sum':
      return sumMoney(list);
    case 'avg':
      return avgMoney(list);
    case 'count':
      return String(countMoney(list));
    case 'min':
      return minMoney(list);
    case 'max':
      return maxMoney(list);
    default:
      throw new RangeError(`Not a totals function: ${describe(fn)}`);
  }
}

/**
 * Test vectors for this file, as plain data (strings and null only, so the object survives JSON). The contracts test runs them
 * against the code above; the frontend copy runs the same table against its copy. Paisa are decimal strings because a BigInt does
 * not survive JSON: compare with `toPaisa(input).toString()`.
 */
export const MONEY_MATH_VECTORS = {
  /** `toPaisa(input).toString() === paisa`. */
  toPaisa: [
    { input: '0', paisa: '0' },
    { input: '0.00', paisa: '0' },
    { input: '-0.00', paisa: '0' },
    { input: '-0', paisa: '0' },
    { input: '1250.5', paisa: '125050' },
    { input: '1250.50', paisa: '125050' },
    { input: '1250', paisa: '125000' },
    { input: '-12500.00', paisa: '-1250000' },
    { input: '0.01', paisa: '1' },
    { input: '0.1', paisa: '10' },
    { input: '-0.05', paisa: '-5' },
    { input: '007.50', paisa: '750' },
    { input: '99999999999.99', paisa: '9999999999999' },
    { input: '90071992547409.93', paisa: '9007199254740993' },
    { input: '123456789012345678901234567890.12', paisa: '12345678901234567890123456789012' },
  ],
  /** Every one of these makes `toPaisa` throw. */
  toPaisaRejected: [
    '',
    ' ',
    '-',
    '.5',
    '-.5',
    '5.',
    '+5',
    '--5',
    '1,250',
    '1,250.00',
    '5,00',
    '1.234',
    '12.3.4',
    '1e5',
    '1 250',
    ' 5',
    '5 ',
    '5\n',
    'NaN',
    'Infinity',
    'abc',
    '1_000',
    '0x10',
    '€5',
    '٣', // an Arabic-Indic digit
    '１２', // full-width digits
  ],
  /** `fromPaisa(BigInt(paisa)) === money`. */
  fromPaisa: [
    { paisa: '0', money: '0.00' },
    { paisa: '1', money: '0.01' },
    { paisa: '5', money: '0.05' },
    { paisa: '-5', money: '-0.05' },
    { paisa: '99', money: '0.99' },
    { paisa: '-99', money: '-0.99' },
    { paisa: '100', money: '1.00' },
    { paisa: '125050', money: '1250.50' },
    { paisa: '-1250000', money: '-12500.00' },
    { paisa: '9999999999999', money: '99999999999.99' },
    { paisa: '12345678901234567890123456789012', money: '123456789012345678901234567890.12' },
  ],
  /** `aggregate(list, fn)` for each of the five functions; `count` is digits as text. */
  aggregate: [
    {
      name: 'design example A: November expenses',
      list: ['15000.00', '42000.00', '8000.00', '3500.00', '0.10', '0.20'],
      sum: '68500.30',
      avg: '11416.72',
      count: '6',
      min: '0.10',
      max: '42000.00',
    },
    {
      name: 'the float trap: 0.1 + 0.2',
      list: ['0.10', '0.20'],
      sum: '0.30',
      avg: '0.15',
      count: '2',
      min: '0.10',
      max: '0.20',
    },
    { name: 'an empty list', list: [], sum: '0.00', avg: null, count: '0', min: null, max: null },
    {
      name: 'zeros (the other side of a line) are ignored',
      list: ['0.00', '1500.00', '0.00', '0.00'],
      sum: '1500.00',
      avg: '1500.00',
      count: '1',
      min: '1500.00',
      max: '1500.00',
    },
    { name: 'only zeros', list: ['0.00', '0.00'], sum: '0.00', avg: null, count: '0', min: null, max: null },
    {
      name: 'negative values',
      list: ['-100.00', '40.00', '-0.01'],
      sum: '-60.01',
      avg: '-20.00',
      count: '3',
      min: '-100.00',
      max: '40.00',
    },
    {
      name: 'values that cancel: the sum is 0.00 (never -0.00) and the average exists',
      list: ['50.00', '-50.00'],
      sum: '0.00',
      avg: '0.00',
      count: '2',
      min: '-50.00',
      max: '50.00',
    },
    {
      name: 'a half paisa rounds up',
      list: ['0.01', '0.02'],
      sum: '0.03',
      avg: '0.02',
      count: '2',
      min: '0.01',
      max: '0.02',
    },
    {
      name: 'a negative half paisa rounds away from zero',
      list: ['-0.01', '-0.02'],
      sum: '-0.03',
      avg: '-0.02',
      count: '2',
      min: '-0.02',
      max: '-0.01',
    },
    {
      name: 'the average divides by the non-zero count',
      list: ['0.01', '0.00', '0.00', '0.02'],
      sum: '0.03',
      avg: '0.02',
      count: '2',
      min: '0.01',
      max: '0.02',
    },
    {
      name: 'a third of a paisa rounds down',
      list: ['0.01', '0.01', '0.02'],
      sum: '0.04',
      avg: '0.01',
      count: '3',
      min: '0.01',
      max: '0.02',
    },
    {
      name: 'one value',
      list: ['12.34'],
      sum: '12.34',
      avg: '12.34',
      count: '1',
      min: '12.34',
      max: '12.34',
    },
    {
      name: 'different spellings of the same kind of number',
      list: ['1250.5', '1250.50', '1250'],
      sum: '3751.00',
      avg: '1250.33',
      count: '3',
      min: '1250.00',
      max: '1250.50',
    },
    {
      name: 'huge values',
      list: ['99999999999.99', '99999999999.99'],
      sum: '199999999999.98',
      avg: '99999999999.99',
      count: '2',
      min: '99999999999.99',
      max: '99999999999.99',
    },
    {
      name: 'above the largest whole number a float holds (2^53 + 1 paisa)',
      list: ['90071992547409.93', '0.01', '0.01'],
      sum: '90071992547409.95',
      avg: '30023997515803.32',
      count: '3',
      min: '0.01',
      max: '90071992547409.93',
    },
  ],
} as const;
