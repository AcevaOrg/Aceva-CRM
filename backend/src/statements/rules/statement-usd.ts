/**
 * Display currency of the statements and reports (Module 10, design 4.12, rule R14; RECONCILIATION A.4 and the currency rule of
 * the common brief). Pure: no Nest, no Prisma, no database.
 *
 * Everything is computed in PKR. PKR is the default: it returns the figures UNCHANGED with the rate "1.000000". USD is an
 * OPTIONAL display switch only; it is never stored, and it is never what a snapshot, a hash, a file name or an audit row holds.
 *
 *   - ONE closing rate for every figure of the answer, the compare column included (so the change percent is the same).
 *   - A line is `round2(pkr / rate)`. A total is `round2(totalPkr / rate)` from the EXACT PKR total, never a sum of rounded lines,
 *     so a printed total can differ from its lines by a few cents (the footer says so, see `displayNote`).
 *   - Checks are decided in PKR: `pass` is kept as it is; only the two amounts are shown in USD.
 *   - A stored snapshot or final carries its own stored rate; the caller builds the display from that rate and its date.
 *
 * The functions work on the contract views (decimal strings, an empty string on a heading line), which is what a live statement
 * becomes after the builder, and what a stored snapshot holds. A builder's `Decimal` amounts are turned into strings with
 * `money()` first.
 */
import type { Currency, FinancialStatementCheckView, FinancialStatementSectionView, FinancialStatementTableView, FinancialStatementView } from '@aceva/contracts';
import { dec, money, round2, type DecimalInput } from '../../common/money';
import { DAY_PATTERN } from '../../common/pakistan-time';
import { dayLabel } from './statement-labels';

/** How the figures are shown: the currency, PKR per 1 USD with six decimals, and the day of that rate (null for PKR). */
export interface DisplayCurrency {
  currency: Currency;
  rate: string;
  rateDate: string | null;
}

/** The default: the exact PKR figures, rate "1.000000". */
export const PKR_DISPLAY: Readonly<DisplayCurrency> = Object.freeze<DisplayCurrency>({ currency: 'PKR', rate: '1.000000', rateDate: null });

/** The sentence the footer and the exports carry for a USD view. */
export const USD_ROUNDING_NOTE =
  'Each line is converted on its own and each total from the exact PKR total, so a total can differ from the sum of its lines by a few cents. Checks are decided in PKR.';

/**
 * A USD display at one rate. The rate is rounded to six decimals (the stored precision) and that rounded rate is the one used and
 * stated, so the printed rate always reproduces the printed figures. Throws a RangeError for a rate that is not above zero, has
 * more than nine whole digits (the contract's limit), or a rate day that is not 'YYYY-MM-DD'.
 */
export function usdDisplay(rate: DecimalInput, rateDate: string): DisplayCurrency {
  const value = dec(rate);
  if (!value.isFinite() || !value.gt(0)) throw new RangeError('The USD rate must be more than zero');
  const rounded = value.toDecimalPlaces(6);
  if (rounded.isZero()) throw new RangeError('The USD rate must be more than zero');
  const fixed = rounded.toFixed(6);
  if (fixed.split('.')[0].length > 9) throw new RangeError('The USD rate has too many digits');
  if (!DAY_PATTERN.test(rateDate)) throw new RangeError(`The rate day must look like 2026-08-31, not ${rateDate}`);
  return { currency: 'USD', rate: fixed, rateDate };
}

/**
 * The latest saved rate on or before `to` (a day). Null when there is none: the service answers 400 `rate_missing`. The list may
 * be in any order; a rate dated after `to` is never used.
 */
export function latestRateOnOrBefore(rates: ReadonlyArray<{ date: string; rate: DecimalInput }>, to: string): { date: string; rate: string } | null {
  let best: { date: string; rate: DecimalInput } | null = null;
  for (const r of rates) if (r.date <= to && (best === null || r.date > best.date)) best = r;
  return best === null ? null : { date: best.date, rate: dec(best.rate).toFixed(6) };
}

/* ------------------------------------------------------------------ amounts */

/**
 * One PKR amount (a decimal string, or '' for a heading line) in the display currency. PKR returns it untouched. USD gives
 * `round2(pkr / rate)` (half away from zero) as a two-decimal string.
 */
export function toDisplayAmount(pkr: string, display: DisplayCurrency): string {
  if (display.currency === 'PKR' || pkr === '') return pkr;
  return money(round2(dec(pkr).div(dec(display.rate))));
}

const convertLineAmounts = <T extends { amount: string; compareAmount?: string }>(line: T, display: DisplayCurrency): T => ({
  ...line,
  amount: toDisplayAmount(line.amount, display),
  ...(line.compareAmount === undefined ? {} : { compareAmount: toDisplayAmount(line.compareAmount, display) }),
});

/** Every line (and its compare amount) of every section. A total line is converted from its own exact PKR amount. */
export function convertSections<S extends FinancialStatementSectionView>(sections: readonly S[], display: DisplayCurrency): S[] {
  if (display.currency === 'PKR') return [...sections];
  return sections.map((s) => ({ ...s, lines: s.lines.map((l) => convertLineAmounts(l, display)) }));
}

/** The two amounts of each check are shown in the display currency; `pass` stays as decided in PKR. */
export function convertChecks(checks: readonly FinancialStatementCheckView[], display: DisplayCurrency): FinancialStatementCheckView[] {
  if (display.currency === 'PKR') return [...checks];
  return checks.map((c) => ({
    ...c,
    left: { ...c.left, amount: toDisplayAmount(c.left.amount, display) },
    right: { ...c.right, amount: toDisplayAmount(c.right.amount, display) },
  }));
}

/**
 * A report table: only the columns of kind `money` are converted (counts, percentages, dates and text are not money). A total row
 * is converted from its own exact PKR cell. An empty cell (null) stays empty.
 */
export function convertTable(table: FinancialStatementTableView, display: DisplayCurrency): FinancialStatementTableView {
  if (display.currency === 'PKR') return { columns: [...table.columns], rows: [...table.rows] };
  const moneyKeys = table.columns.filter((c) => c.kind === 'money').map((c) => c.key);
  return {
    columns: [...table.columns],
    rows: table.rows.map((row) => {
      const cells = { ...row.cells };
      for (const key of moneyKeys) {
        const value = cells[key];
        if (typeof value === 'string') cells[key] = toDisplayAmount(value, display);
      }
      return { ...row, cells };
    }),
  };
}

/** The parts of a view this module changes. */
type ConvertibleView = Pick<FinancialStatementView, 'currency' | 'rate' | 'rateDate' | 'sections' | 'checks'> & { table?: FinancialStatementTableView };

/**
 * The whole answer in the display currency: sections, checks and table, plus `currency`, `rate` and `rateDate`. The view given
 * must be in PKR (a second conversion would be a bug, so it throws). With the PKR display the figures are returned unchanged.
 */
export function convertView<V extends ConvertibleView>(view: V, display: DisplayCurrency): V {
  if (view.currency !== 'PKR') throw new RangeError('The view is already in a display currency; convert the PKR figures once');
  const converted = {
    ...view,
    currency: display.currency,
    rate: display.rate,
    rateDate: display.rateDate,
    sections: convertSections(view.sections, display),
    checks: convertChecks(view.checks, display),
    ...(view.table === undefined ? {} : { table: convertTable(view.table, display) }),
  };
  return converted as V;
}

/**
 * The footer sentence of a USD view ("Converted at 281.000000 PKR per USD (rate of 31 Aug 2026). ..."); null for PKR, which has
 * nothing to explain.
 */
export function displayNote(display: DisplayCurrency): string | null {
  if (display.currency === 'PKR') return null;
  const rateDay = display.rateDate === null ? '' : ` (rate of ${dayLabel(display.rateDate)})`;
  return `Converted at ${display.rate} PKR per USD${rateDay}. ${USD_ROUNDING_NOTE}`;
}
