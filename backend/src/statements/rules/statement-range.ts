/**
 * The range rule of every statement and report request (Module 10, design 5.1). Pure: no Nest, no Prisma, no database.
 *
 * `from` and `to` are real calendar days ('YYYY-MM-DD'), `from <= to`, and at most 3,660 days apart (the contract schema says the
 * same; the service answers 400 `invalid_range` with the text this returns, so a caller other than the HTTP route, such as the
 * snapshot consumer or the exporter, is held to the same rule).
 */
import { FINANCIAL_STATEMENT_MAX_RANGE_DAYS } from '@aceva/contracts';
import { DAY_PATTERN } from '../../common/pakistan-time';

const MS_PER_DAY = 86_400_000;

/** A real calendar day: the text shape is right and the day exists ('2026-02-30' is refused). */
export function isRealDay(day: string): boolean {
  return DAY_PATTERN.test(day) && new Date(`${day}T00:00:00.000Z`).toISOString().slice(0, 10) === day;
}

/** The reason a range is not allowed, or null when it is. */
export function rangeProblem(from: string, to: string): string | null {
  if (!isRealDay(from) || !isRealDay(to)) return 'Dates must be real days like 2026-08-31';
  if (from > to) return 'The range ends before it starts';
  const days = Math.round((Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / MS_PER_DAY);
  if (days > FINANCIAL_STATEMENT_MAX_RANGE_DAYS) return `The range is longer than ${FINANCIAL_STATEMENT_MAX_RANGE_DAYS} days`;
  return null;
}
