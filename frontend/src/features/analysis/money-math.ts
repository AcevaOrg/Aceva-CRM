/**
 * Exact money math for the totals bar of the spreadsheet (Module 11, design 4.1).
 *
 * THIS IS A LOCAL COPY of `packages/contracts/src/money-math.ts` and it must give the same answer as that file, to the paisa: the footer
 * of the grid, the server `totals` of a page and the CSV may never disagree. It is a copy and not an import because the website only
 * imports TYPES from `@aceva/contracts` (the package has no browser build: `main` is `dist/index.js`, and `next.config.ts` does not
 * transpile it), so a runtime import is not safe here (the same finding as `features/statements/change-percent.ts`).
 *
 * Money is a decimal STRING with at most two decimals ("1250.5", "-12500.00"). Every function works on whole paisa (a BigInt: 1250.50 is
 * 125050n), never on a float: 0.1 + 0.2 is 0.30000000000000004, and a sum of 6 or 7 figure amounts drifts after a few thousand rows.
 * A ledger line has a debit OR a credit and the other side is "0.00", so `count`, `avg`, `min` and `max` look at the NON-ZERO values only;
 * `sum` sees everything. Bad input is a bug in the caller: every function throws a RangeError for text that is not an amount.
 *
 * No imports on purpose: this file can be loaded outside Next for a check (see the scratch comparison against `MONEY_MATH_VECTORS`).
 *
 * The test vectors of the contracts (`MONEY_MATH_VECTORS`, kept here as a table because the website has no test runner):
 *
 *   toPaisa(input) = paisa
 *     '0' 0 | '0.00' 0 | '-0.00' 0 | '-0' 0 | '1250.5' 125050 | '1250.50' 125050 | '1250' 125000 | '-12500.00' -1250000 | '0.01' 1
 *     '0.1' 10 | '-0.05' -5 | '007.50' 750 | '99999999999.99' 9999999999999 | '90071992547409.93' 9007199254740993
 *     '123456789012345678901234567890.12' 12345678901234567890123456789012
 *   toPaisa(input) throws
 *     '' ' ' '-' '.5' '-.5' '5.' '+5' '--5' '1,250' '1,250.00' '5,00' '1.234' '12.3.4' '1e5' '1 250' ' 5' '5 ' '5\n' 'NaN' 'Infinity'
 *     'abc' '1_000' '0x10' a euro sign + '5', an Arabic-Indic digit, full-width digits
 *   fromPaisa(paisa) = money
 *     0 '0.00' | 1 '0.01' | 5 '0.05' | -5 '-0.05' | 99 '0.99' | -99 '-0.99' | 100 '1.00' | 125050 '1250.50' | -1250000 '-12500.00'
 *     9999999999999 '99999999999.99' | 12345678901234567890123456789012 '123456789012345678901234567890.12'
 *   aggregate(list, fn)                                           sum         avg          count  min          max
 *     A  ['15000.00','42000.00','8000.00','3500.00','0.10','0.20']  '68500.30'  '11416.72'   '6'    '0.10'       '42000.00'
 *     float trap ['0.10','0.20']                                    '0.30'      '0.15'       '2'    '0.10'       '0.20'
 *     empty []                                                      '0.00'      null         '0'    null         null
 *     zeros ignored ['0.00','1500.00','0.00','0.00']                '1500.00'   '1500.00'    '1'    '1500.00'    '1500.00'
 *     only zeros ['0.00','0.00']                                    '0.00'      null         '0'    null         null
 *     negatives ['-100.00','40.00','-0.01']                         '-60.01'    '-20.00'     '3'    '-100.00'    '40.00'
 *     cancel ['50.00','-50.00']                                     '0.00'      '0.00'       '2'    '-50.00'     '50.00'
 *     half paisa up ['0.01','0.02']                                 '0.03'      '0.02'       '2'    '0.01'       '0.02'
 *     negative half ['-0.01','-0.02']                               '-0.03'     '-0.02'      '2'    '-0.02'      '-0.01'
 *     non-zero count ['0.01','0.00','0.00','0.02']                  '0.03'      '0.02'       '2'    '0.01'       '0.02'
 *     a third down ['0.01','0.01','0.02']                           '0.04'      '0.01'       '3'    '0.01'       '0.02'
 *     one value ['12.34']                                           '12.34'     '12.34'      '1'    '12.34'      '12.34'
 *     spellings ['1250.5','1250.50','1250']                         '3751.00'   '1250.33'    '3'    '1250.00'    '1250.50'
 *     huge ['99999999999.99','99999999999.99']                      '199999999999.98' '99999999999.99' '2' '99999999999.99' '99999999999.99'
 *     above 2^53 ['90071992547409.93','0.01','0.01']                '90071992547409.95' '30023997515803.32' '3' '0.01' '90071992547409.93'
 */

/** The five functions of the totals bar, in the order the screen offers them. */
export const MONEY_AGG_FNS = ["sum", "avg", "count", "min", "max"] as const;
export type AggFn = (typeof MONEY_AGG_FNS)[number];

/** Optional minus, digits, then nothing or a dot with one or two decimals. No plus sign, no commas, no spaces, no exponent. */
const MONEY_TEXT = /^(-?)(\d+)(?:\.(\d{1,2}))?$/;

function describe(value: unknown): string {
  return typeof value === "string" ? JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}...` : value) : `a ${value === null ? "null" : typeof value}`;
}

/**
 * "1250.5" gives 125050n, "-0.05" gives -5n, "-0.00" gives 0n. Accepts an optional "-", digits, and 0 to 2 decimals. Thousands
 * commas are NOT accepted (the API never sends them), nor "+5", ".5", "5.", spaces or an exponent: all throw a RangeError.
 */
export function toPaisa(value: string): bigint {
  const m = typeof value === "string" ? MONEY_TEXT.exec(value) : null;
  if (!m) throw new RangeError(`Not an amount with at most 2 decimals: ${describe(value)}`);
  const paisa = BigInt(m[2] + (m[3] ?? "").padEnd(2, "0"));
  return m[1] === "-" ? -paisa : paisa;
}

/** Back to text with exactly two decimals; the minus sign is kept and a zero never prints as "-0.00". 125050n gives "1250.50". */
export function fromPaisa(paisa: bigint): string {
  if (typeof paisa !== "bigint") throw new RangeError(`Paisa must be a BigInt, not ${describe(paisa)}`);
  const negative = paisa < BigInt(0);
  const abs = negative ? -paisa : paisa;
  const text = `${abs / BigInt(100)}.${String(abs % BigInt(100)).padStart(2, "0")}`;
  return negative ? `-${text}` : text;
}

const ZERO = BigInt(0);

/** Every value as paisa, zeros left out. Also the place where malformed text throws, whatever the function. */
function nonZeroPaisa(list: readonly string[]): bigint[] {
  return list.map(toPaisa).filter((p) => p !== ZERO);
}

/** The exact sum, "0.00" for an empty list. */
export function sumMoney(list: readonly string[]): string {
  let total = ZERO;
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
  let sum = ZERO;
  for (const p of values) sum += p;
  const n = BigInt(values.length);
  const abs = sum < ZERO ? -sum : sum;
  let rounded = abs / n;
  if ((abs % n) * BigInt(2) >= n) rounded += BigInt(1);
  return fromPaisa(sum < ZERO ? -rounded : rounded);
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
    case "sum":
      return sumMoney(list);
    case "avg":
      return avgMoney(list);
    case "count":
      return String(countMoney(list));
    case "min":
      return minMoney(list);
    case "max":
      return maxMoney(list);
    default:
      throw new RangeError(`Not a totals function: ${describe(fn)}`);
  }
}
