/**
 * The pure rules around the month-close snapshot (Module 10, design 3.3, 3.5, 4.14, 6.2 to 6.4; RECONCILIATION A.13, A.14, A.15, B3).
 * No Nest, no Prisma, no database. The snapshot service reads the rows and hands plain facts in; this file decides.
 *
 *   - Names that never change once deployed: the outbox consumer `statements.snapshot` (deliveries are recorded per consumer name)
 *     and the job `statements.snapshot_backfill` with the dedupe key `statements.snapshot_backfill:<month>:<version>`.
 *   - Which version a close takes: the number of `close_approved` events of the month (`closeNumber`, design 4.14), and only while the
 *     month is `closed` now. A month that is not closed, or that is "closed" with no `close_approved` event at all (a state the app
 *     cannot produce), has nothing to snapshot: version 0 does not exist.
 *   - A close is complete when all five statements are stored for (month, version). A close that is half stored cannot happen (one
 *     transaction inserts the five rows) but is treated as missing, so the repair writes nothing twice (the unique key refuses it).
 *   - The audit row of a snapshot is `statements.snapshot_created` (the consumer) or `statements.snapshot_backfilled` (the job), actor
 *     null, details `{ month, version, types, allChecksPass, closedByEmpId }`: no figure, no amount, no UUID (the strict contract
 *     schema refuses any other key).
 */
import { FINANCIAL_STATEMENT_TYPES, financialStatementSnapshotAuditDetailsSchema, type FinancialStatementType } from '@aceva/contracts';
import { closeNumber, type PeriodFact } from './statement-status';

/** The outbox consumer of `finance.period.closed` (Module 10). Never renamed. */
export const SNAPSHOT_CONSUMER = 'statements.snapshot';

/** The job that repairs closed months that have no snapshot (Module 10, design 6.4). Never renamed. */
export const SNAPSHOT_BACKFILL_JOB = 'statements.snapshot_backfill';

/**
 * One backfill job per month AND close version, never made twice (`JobRunner.scheduleOnce`). The version is part of the key so a month that
 * was repaired, reopened and closed again (version 2) can be repaired again if the event of the later close is lost.
 */
export function snapshotBackfillKey(month: string, version: number): string {
  return `${SNAPSHOT_BACKFILL_JOB}:${month}:${version}`;
}

/** Where a snapshot came from: the close event (the consumer) or the repair job. */
export type SnapshotSource = 'close' | 'backfill';

export function snapshotAuditAction(source: SnapshotSource): 'statements.snapshot_created' | 'statements.snapshot_backfilled' {
  return source === 'backfill' ? 'statements.snapshot_backfilled' : 'statements.snapshot_created';
}

/** The audit target of a snapshot: `2026-07:v1`. */
export function snapshotTargetId(month: string, version: number): string {
  return `${month}:v${version}`;
}

/** A stored snapshot row as far as these rules need it. */
export interface SnapshotRowFact {
  month: string;
  version: number;
  type: string;
}

/**
 * The version a close of this month takes now: the number of `close_approved` events, when the month is closed. Null when there is
 * nothing to snapshot (the month is open or closing, or it has no `close_approved` event).
 */
export function snapshotVersionToTake(period: PeriodFact): number | null {
  if (period.status !== 'closed') return null;
  const version = closeNumber(period.events);
  return version >= 1 ? version : null;
}

/** The statement types that are NOT stored yet for (month, version), in the order of `FINANCIAL_STATEMENT_TYPES`. */
export function missingTypes(rows: readonly SnapshotRowFact[], month: string, version: number): FinancialStatementType[] {
  const have = new Set(rows.filter((r) => r.month === month && r.version === version).map((r) => r.type));
  return FINANCIAL_STATEMENT_TYPES.filter((type) => !have.has(type));
}

/**
 * The months the backfill has to repair: closed now, with a close number of at least 1, whose CURRENT close does not have all five
 * statements stored. Oldest month first. A month that was reopened and not closed again is not listed (nothing is current).
 */
export function monthsMissingSnapshot(periods: readonly PeriodFact[], rows: readonly SnapshotRowFact[]): string[] {
  return periods
    .filter((p) => {
      const version = snapshotVersionToTake(p);
      return version !== null && missingTypes(rows, p.month, version).length > 0;
    })
    .map((p) => p.month)
    .sort((a, b) => a.localeCompare(b));
}

export interface SnapshotAuditInput {
  month: string;
  version: number;
  types: readonly FinancialStatementType[];
  /** Every one of the six checks held when the snapshot was taken (a failing check does not stop the snapshot, design M10-D5). */
  allChecksPass: boolean;
  /** The Emp-ID of the person who approved the close, or null when no such person is known. */
  closedByEmpId: string | null;
}

/** The `details` of the snapshot audit row. Parsed through the strict contract schema, so a figure can never be added by mistake. */
export function snapshotAuditDetails(input: SnapshotAuditInput): { month: string; version: number; types: FinancialStatementType[]; allChecksPass: boolean; closedByEmpId: string | null } {
  return financialStatementSnapshotAuditDetailsSchema.parse({
    month: input.month,
    version: input.version,
    types: [...input.types],
    allChecksPass: input.allChecksPass,
    closedByEmpId: input.closedByEmpId,
  });
}
