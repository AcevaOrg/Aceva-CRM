/**
 * The pure rules around "mark a statement final" (Module 10, design 4.13, 5.2, 6.3 and 7; RECONCILIATION A.6, A.20, B30). No Nest, no
 * Prisma, no database. The service reads the books and calls `finalEligibility` (statement-status.ts); this file turns its refusal into
 * the API answer and builds the audit details.
 *
 * Who may mark a statement final is the route's business (`statements.view` and `finance.close_approve`: the Director only). What may be
 * marked final is `finalEligibility`'s: one of the five statements, a range that is not one whole closed month (that is already a
 * snapshot), every month of the range closed, EVERY one of the six checks passing, no valid final for the same range yet.
 *
 * The audit details are `{ sha256, checksPassed, count }` and nothing else (no amount, no figure): the hash of the stored content, the
 * labels of the checks that passed, and how many checks were run. A final is only stored when all six passed, so `count` always equals
 * the number of labels, and a reader of the audit log sees "6 of 6" without opening the statement.
 */
import { financialStatementFinalAuditDetailsSchema, type FinancialStatementCheckView } from '@aceva/contracts';
import { monthLabel } from './statement-labels';
import type { FinalEligibility } from './statement-status';

/** What the API answers for a refusal: the status, the stable code, the words, and the extra fields the screen reads. */
export interface FinalRefusal {
  status: 400 | 409;
  code: 'not_a_statement' | 'already_snapshot' | 'period_not_closed' | 'checks_failed' | 'already_final';
  message: string;
  extra: Record<string, unknown>;
}

/** The audit target of a final: `balance-sheet:2026-09-01..2026-10-31`. */
export function finalTargetId(type: string, from: string, to: string): string {
  return `${type}:${from}..${to}`;
}

/** The key of the advisory lock that serves two marks of the same statement and range one after the other (the service takes its `hashtext`). */
export function finalLockKey(type: string, from: string, to: string): string {
  return `statement_final:${type}:${from}..${to}`;
}

export function periodNotClosedMessage(months: readonly string[]): string {
  return `Every month of the range must be closed before a statement is marked final. Not closed: ${months.map(monthLabel).join(', ')}`;
}

export function checksFailedMessage(failedLabels: readonly string[]): string {
  return `A statement is marked final only when all six checks pass. These do not: ${failedLabels.join('; ')}`;
}

/**
 * The refusal for a verdict that is not ok. `checks` are the six checks of the range (every one, with its own `pass`), which a
 * `checks_failed` answer carries so the screen can show which ones failed and by how much.
 */
export function refusalOf(verdict: Exclude<FinalEligibility, { ok: true }>, checks: readonly FinancialStatementCheckView[]): FinalRefusal {
  switch (verdict.code) {
    case 'not_a_statement':
      return { status: 400, code: 'not_a_statement', message: 'Only a financial statement can be marked final: balance sheet, income, cash flow, equity or comprehensive income', extra: {} };
    case 'already_snapshot':
      return {
        status: 409,
        code: 'already_snapshot',
        message: 'This is one whole closed month, so it is already saved as the snapshot of that month. There is nothing to mark final',
        extra: {},
      };
    case 'period_not_closed':
      return { status: 409, code: 'period_not_closed', message: periodNotClosedMessage(verdict.months), extra: { months: [...verdict.months] } };
    case 'checks_failed':
      return { status: 409, code: 'checks_failed', message: checksFailedMessage(verdict.failedChecks), extra: { checks: [...checks] } };
    case 'already_final':
      return { status: 409, code: 'already_final', message: 'This statement is already marked final for this range', extra: {} };
  }
}

/**
 * The `details` of the audit row `statements.marked_final`: the content hash, the labels of the checks that passed, how many checks
 * were run. Parsed through the strict contract schema, so a field that is not listed (an amount, a left or right figure) can never
 * be added by mistake.
 */
export function finalAuditDetails(sha256: string, checks: ReadonlyArray<{ label: string; pass: boolean }>): { sha256: string; checksPassed: string[]; count: number } {
  return financialStatementFinalAuditDetailsSchema.parse({ sha256, checksPassed: checks.filter((c) => c.pass).map((c) => c.label), count: checks.length });
}
