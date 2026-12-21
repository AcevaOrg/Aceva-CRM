import { dec, Decimal, money, round2, sum, ZERO, type DecimalInput } from '../common/money';

/**
 * Fixed salary payroll, as pure functions over exact decimals. No database, no clock.
 *
 *   deductions = advance salary + income tax + other deductions      (each optional: empty means zero)
 *   net salary = fixed salary - deductions                           (never below zero: the server refuses it)
 *
 * There is no overtime, bonus, commission, allowance, attendance deduction or automatic tax. Every amount is rounded half up
 * to 2 decimals; sums of 2-decimal amounts are exact.
 */

export interface LineAmounts {
  fixedSalary: DecimalInput;
  advance: DecimalInput;
  tax: DecimalInput;
  other: DecimalInput;
}

export interface LineFigures {
  fixedSalary: Decimal;
  advance: Decimal;
  tax: Decimal;
  other: Decimal;
  deductions: Decimal;
  net: Decimal;
}

/** The figures of one employee's month. `net` may be negative here; the caller refuses to save a negative net. */
export function lineFigures(input: LineAmounts): LineFigures {
  const fixedSalary = round2(dec(input.fixedSalary));
  const advance = round2(dec(input.advance));
  const tax = round2(dec(input.tax));
  const other = round2(dec(input.other));
  const deductions = round2(advance.plus(tax).plus(other));
  return { fixedSalary, advance, tax, other, deductions, net: round2(fixedSalary.minus(deductions)) };
}

export interface TotalsInput extends LineAmounts {
  paid: boolean;
}

export interface Totals {
  employees: number;
  fixedSalary: Decimal;
  advance: Decimal;
  tax: Decimal;
  other: Decimal;
  deductions: Decimal;
  net: Decimal;
  paidCount: number;
  paidAmount: Decimal;
  unpaidCount: number;
  unpaidAmount: Decimal;
}

export function totalsOf(lines: Iterable<TotalsInput>): Totals {
  const rows = [...lines].map((l) => ({ ...lineFigures(l), paid: l.paid }));
  const paid = rows.filter((r) => r.paid);
  const unpaid = rows.filter((r) => !r.paid);
  return {
    employees: rows.length,
    fixedSalary: sum(rows.map((r) => r.fixedSalary)),
    advance: sum(rows.map((r) => r.advance)),
    tax: sum(rows.map((r) => r.tax)),
    other: sum(rows.map((r) => r.other)),
    deductions: sum(rows.map((r) => r.deductions)),
    net: sum(rows.map((r) => r.net)),
    paidCount: paid.length,
    paidAmount: sum(paid.map((r) => r.net)),
    unpaidCount: unpaid.length,
    unpaidAmount: sum(unpaid.map((r) => r.net)),
  };
}

/** The totals as the decimal strings the API sends. */
export function totalsView(t: Totals) {
  return {
    employees: t.employees,
    fixedSalary: money(t.fixedSalary),
    advance: money(t.advance),
    tax: money(t.tax),
    other: money(t.other),
    deductions: money(t.deductions),
    net: money(t.net),
    paidCount: t.paidCount,
    paidAmount: money(t.paidAmount),
    unpaidCount: t.unpaidCount,
    unpaidAmount: money(t.unpaidAmount),
  };
}

export const EMPTY_TOTALS: Totals = totalsOf([]);
export { ZERO };
