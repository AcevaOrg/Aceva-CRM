import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Clock } from '../common/clock';
import { MONTH_PATTERN } from '../common/pakistan-time';
import { JobRunner } from '../jobs/job-runner.service';
import { PrismaService } from '../prisma/prisma.service';
import { SNAPSHOT_BACKFILL_JOB, snapshotBackfillKey, snapshotVersionToTake } from './rules/statement-snapshot-rules';
import { StatementDataService } from './statement-data.service';
import { StatementSnapshotService, type SnapshotOutcome } from './statement-snapshot.service';

/**
 * Module 10's repair job `statements.snapshot_backfill` (design 6.4), for a database that already has a closed month with no
 * snapshot (the month was closed before the consumer existed, or its event was lost). Fresh and production databases normally have
 * nothing to do.
 *
 *   - The handler is registered in `onModuleInit` on the ONE shared JobRunner (the job type never changes once deployed).
 *   - `StatementsModule.onApplicationBootstrap` calls `scheduleMissing()` when background work is on
 *     (OUTBOX_DISPATCH_INTERVAL_MS > 0, the pattern of the other timers; tests switch it off and call it themselves): one job per month and close version,
 *     dedupe key `statements.snapshot_backfill:<month>:<version>` (`scheduleOnce`: never made twice, never re-armed once it ran, but a later
 *     close of the same month has its own version and so its own job), due now.
 *   - The handler calls `StatementSnapshotService.ensure(month, <the Emp-ID of the person who closed it>, 'backfill')`, which stores
 *     the five statements and writes the audit row `statements.snapshot_backfilled`. It does nothing when the snapshot is already
 *     there or the month is not closed (so a job that ran late, after the consumer had done the work, is harmless).
 */
@Injectable()
export class StatementSnapshotBackfill implements OnModuleInit {
  private readonly logger = new Logger('StatementSnapshotBackfill');

  constructor(
    private readonly jobs: JobRunner,
    private readonly clock: Clock,
    private readonly prisma: PrismaService,
    private readonly data: StatementDataService,
    private readonly snapshots: StatementSnapshotService,
  ) {}

  /** Registers the job type on the JobRunner. The handler throws only for a real failure, so the runner retries it. */
  onModuleInit(): void {
    this.jobs.register(SNAPSHOT_BACKFILL_JOB, async (payload) => {
      await this.run(String(payload.month));
    });
  }

  /**
   * Schedules one job per closed month whose current close has no complete snapshot (the key holds the close version). Returns the months it
   * scheduled now (a month that already has the job of its current close is not counted). Never writes a snapshot itself.
   */
  async scheduleMissing(): Promise<string[]> {
    const scheduled: string[] = [];
    const missing = await this.snapshots.monthsMissingSnapshot();
    for (const period of missing.length ? await this.data.periodStatus(this.prisma, missing) : []) {
      const version = snapshotVersionToTake(period);
      if (version === null) continue;
      if (await this.jobs.scheduleOnce(SNAPSHOT_BACKFILL_JOB, snapshotBackfillKey(period.month, version), this.clock.now(), { month: period.month }, null)) scheduled.push(period.month);
    }
    if (scheduled.length) this.logger.log(`Scheduled the snapshot repair of ${scheduled.length} closed month(s): ${scheduled.join(', ')}`);
    return scheduled;
  }

  /** The job: stores the missing snapshot of `month` (source `backfill`). */
  async run(month: string): Promise<SnapshotOutcome> {
    if (!MONTH_PATTERN.test(month)) throw new Error(`The job names a month that does not look like 2026-08: ${month}`);
    const [period] = await this.data.periodStatus(this.prisma, [month]);
    if (period.status !== 'closed') return { outcome: 'not_closed' };
    const closer = period.closedById ? await this.prisma.employee.findUnique({ where: { id: period.closedById }, select: { empId: true } }) : null;
    return this.snapshots.ensure(month, closer?.empId ?? null, 'backfill');
  }
}
