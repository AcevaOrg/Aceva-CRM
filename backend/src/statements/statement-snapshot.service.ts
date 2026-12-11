import { Injectable, Logger } from '@nestjs/common';
import { FINANCIAL_STATEMENT_TYPES, type FinancialStatementType } from '@aceva/contracts';
import { AuditService } from '../access/audit.service';
import { isSerializationFailure, isUniqueViolation } from '../common/db-rules';
import { dbDate, firstDayOfMonth, lastDayOfMonth, MONTH_PATTERN } from '../common/pakistan-time';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { contentOf } from './rules/statement-compute';
import { contentHash } from './rules/statement-hash';
import {
  missingTypes,
  monthsMissingSnapshot,
  snapshotAuditAction,
  snapshotAuditDetails,
  snapshotTargetId,
  snapshotVersionToTake,
  type SnapshotSource,
} from './rules/statement-snapshot-rules';
import { StatementDataService, type StatementDb } from './statement-data.service';
import { StatementsService } from './statements.service';

/**
 * One snapshot transaction reads the whole books of a month and writes six rows (five statements and the audit row). It runs at
 * REPEATABLE READ: the accounts, the figures and the exchange effect are read from ONE state of the books (at READ COMMITTED a posting
 * that commits between those reads would give a snapshot that mixes two states). The first statement is the share lock on the period
 * row, so a reopen that commits meanwhile makes the lock fail (PostgreSQL 40001) instead of letting a stale month be stored.
 */
const TX_OPTIONS = { timeout: 30_000, maxWait: 10_000, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead };

/** What `ensure` came to. Every answer except an error means "nothing more to do for this close". */
export type SnapshotOutcome =
  /** The five statements of the current close were stored by this call. */
  | { outcome: 'created'; version: number }
  /** The five statements of the current close were already stored (an earlier run, or another server got there first). */
  | { outcome: 'exists'; version: number }
  /** The month is not closed now (or has no close to number): nothing to store; the next close will take its own snapshot. */
  | { outcome: 'not_closed' };

type Look = { kind: 'todo'; version: number } | { kind: 'exists'; version: number } | { kind: 'not_closed' };

/**
 * Module 10: the month-close snapshot (design 3.3, 3.5, 6.2, 6.4; RECONCILIATION A.13 to A.15, B3). When a month is closed, the five
 * statements of that whole month are built once, in PKR, and stored for ever (`statement_snapshots`, insert-only). Called by the outbox
 * consumer `statements.snapshot` (source `close`) and by the repair job `statements.snapshot_backfill` (source `backfill`).
 *
 * `ensure(month, byEmpId, source)`:
 *   1. does nothing when the month is not `closed` now (the event was late and the month was reopened; the next close snapshots it);
 *   2. takes the close number n (`closeNumber`: the count of `close_approved` events, so close, reopen, close is version 2);
 *   3. does nothing when all five statements of (month, n) are stored;
 *   4. otherwise, in ONE transaction (30 s): holds a share lock on the period row (a reopen waits until the snapshot is stored, so the
 *      version, the closed state and the figures belong together), looks again, reads the finance-year start month and the latest USD
 *      rate on or before the last day (null allowed), builds the five statements with `StatementsService.compute` (the same code as the
 *      live read), inserts the five rows (version n, the source, `created_by` = the employee with that Emp-ID or null, the SHA-256 of
 *      the content) and writes ONE audit row (`statements.snapshot_created`, or `statements.snapshot_backfilled` for the repair; actor
 *      null; `{ month, version, types, allChecksPass, closedByEmpId }`, never a figure).
 *   5. a failing check does NOT stop the insert: a snapshot is the record of what the books said (M10-D5), stored with
 *      `allChecksPass: false` and shown red.
 * A unique violation means another server stored the same version first: treated as done (its transaction holds the audit row; this
 * one rolled back, so there is exactly one). Idempotent and safe to retry: the outbox may deliver an event again, and a late first
 * event for a month that has since been closed a second time still stores version 2 once.
 *
 * The books are PKR; the USD rate stored with the rows is the closing rate on or before the month's last day, kept only so the screen's
 * optional USD view of a snapshot never changes. Nothing here is ever a USD amount.
 */
@Injectable()
export class StatementSnapshotService {
  private readonly logger = new Logger('StatementSnapshot');

  constructor(
    private readonly prisma: PrismaService,
    private readonly statements: StatementsService,
    private readonly data: StatementDataService,
    private readonly audit: AuditService,
  ) {}

  /** See the class comment. `byEmpId` is the Emp-ID of the person who approved the close (null when unknown). */
  async ensure(month: string, byEmpId: string | null, source: SnapshotSource): Promise<SnapshotOutcome> {
    if (!MONTH_PATTERN.test(month)) throw new RangeError(`A month must look like 2026-08, not ${month}`);

    // The quick look, outside any transaction: most calls (a retry, a late event, a second server) end here.
    const look = await this.look(this.prisma, month);
    if (look.kind !== 'todo') return this.answer(look);

    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.holdMonth(tx, month);
        const again = await this.look(tx, month);
        if (again.kind !== 'todo') return this.answer(again);
        await this.store(tx, month, again.version, byEmpId, source);
        return { outcome: 'created', version: again.version } as const;
      }, TX_OPTIONS);
    } catch (error) {
      // Another server stored the same version between our look and our insert: its rows and its audit row stand, ours rolled back.
      if (isUniqueViolation(error)) return { outcome: 'exists', version: look.version };
      // The database's own guard (trigger `check_statement_snapshot`): the month stopped being closed. Cannot happen under the share lock.
      if (/\(period_not_closed\)/.test(String((error as { message?: unknown } | null)?.message ?? ''))) return { outcome: 'not_closed' };
      // A reopen (or another close) committed after the transaction began: look again outside it. A reopened month ends here; anything
      // else is thrown, and the outbox delivers the event again.
      if (isSerializationFailure(error)) {
        const now = await this.look(this.prisma, month);
        if (now.kind !== 'todo') return this.answer(now);
      }
      throw error;
    }
  }

  /**
   * The closed months whose current close has no complete snapshot, oldest first (what the backfill job repairs). Two queries for any
   * number of months: the closed periods with their events, and the (month, version, type) of the stored rows (never their content).
   */
  async monthsMissingSnapshot(db: StatementDb = this.prisma): Promise<string[]> {
    const closed = await db.financePeriod.findMany({ where: { status: 'closed' }, select: { month: true } });
    if (closed.length === 0) return [];
    const months = closed.map((p) => p.month);
    const [periods, stored] = await Promise.all([
      this.data.periodStatus(db, months),
      db.statementSnapshot.findMany({ where: { month: { in: months } }, select: { month: true, version: true, statementType: true } }),
    ]);
    return monthsMissingSnapshot(
      periods,
      stored.map((r) => ({ month: r.month, version: r.version, type: r.statementType })),
    );
  }

  // ------------------------------------------------------------------------------------------------------ steps

  private answer(look: Exclude<Look, { kind: 'todo' }>): SnapshotOutcome {
    return look.kind === 'exists' ? { outcome: 'exists', version: look.version } : { outcome: 'not_closed' };
  }

  /** Is the month closed now, which version is its current close, and are the five rows of that version already there? */
  private async look(db: StatementDb, month: string): Promise<Look> {
    const [period] = await this.data.periodStatus(db, [month]);
    const version = snapshotVersionToTake(period);
    if (version === null) return { kind: 'not_closed' };
    const stored = await db.statementSnapshot.findMany({ where: { month, version }, select: { month: true, version: true, statementType: true } });
    const missing = missingTypes(
      stored.map((r) => ({ month: r.month, version: r.version, type: r.statementType })),
      month,
      version,
    );
    return missing.length === 0 ? { kind: 'exists', version } : { kind: 'todo', version };
  }

  /**
   * A share lock on the period row until this transaction ends. A reopen (an UPDATE of the row) waits for it, so the month stays
   * closed, and its close number stays the one just read, while the books are read and the rows are written.
   */
  private async holdMonth(tx: StatementDb, month: string): Promise<void> {
    await tx.$queryRaw`SELECT month FROM finance_periods WHERE month = ${month} FOR SHARE`;
  }

  /** Builds the five statements of the whole month and writes the five rows and the audit row. Runs inside the transaction. */
  private async store(tx: Prisma.TransactionClient, month: string, version: number, byEmpId: string | null, source: SnapshotSource): Promise<void> {
    const from = firstDayOfMonth(month);
    const to = lastDayOfMonth(month);
    const [fyStartMonth, rate, person] = await Promise.all([
      this.data.financeYearStartMonth(tx),
      this.data.rateOn(tx, to),
      byEmpId ? tx.employee.findUnique({ where: { empId: byEmpId }, select: { id: true, empId: true } }) : Promise.resolve(null),
    ]);
    const set = await this.statements.compute(tx, from, to, fyStartMonth);

    const types: FinancialStatementType[] = [...FINANCIAL_STATEMENT_TYPES];
    await tx.statementSnapshot.createMany({
      data: types.map((type) => {
        const content = contentOf(set, type);
        return {
          month,
          version,
          statementType: type,
          fromDate: dbDate(content.from),
          toDate: dbDate(content.to),
          financeYearStartMonth: content.financeYearStartMonth,
          usdRate: rate?.rate ?? null,
          usdRateDate: rate ? dbDate(rate.date) : null,
          // Exactly what the hash covers (sections and the statement's own check); `undefined` keys are dropped by the round trip.
          content: JSON.parse(JSON.stringify({ sections: content.sections, checks: content.checks })) as Prisma.InputJsonValue,
          contentSha256: contentHash(content),
          source,
          createdBy: person?.id ?? null,
        };
      }),
    });

    await this.audit.record(
      {
        actorId: null,
        action: snapshotAuditAction(source),
        targetType: 'statement_snapshot',
        targetId: snapshotTargetId(month, version),
        details: snapshotAuditDetails({ month, version, types, allChecksPass: set.allChecksPass, closedByEmpId: person?.empId ?? null }),
      },
      tx,
    );
    this.logger.log(`Stored the statement snapshot of ${month} (version ${version}, ${source}${set.allChecksPass ? '' : ', a check fails'})`);
  }
}
