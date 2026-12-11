import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { Clock } from '../common/clock';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { JobRunner } from '../jobs/job-runner.service';
import { BackupOffsiteService } from './backup-offsite.service';
import { BackupService } from './backup.service';
import { RestoreTesterService } from './restore-tester.service';
import { BACKUP_MANUAL_JOB, BACKUP_NIGHTLY_JOB, BACKUP_OFFSITE_RETRY_JOB, BACKUP_RESTORE_TEST_JOB, ENSURE_EVERY_MS, backupJobsArmed, offsiteRetryJobKey } from './rules/backup-config';
import { nightlyJobToArm, pkMonthOf, restoreTestJobKey, restoreTestRunAt } from './rules/backup-rules';

/**
 * Module 12: the jobs of the backup, on the ONE JobRunner (never a second one).
 *
 *  - `backup.nightly`      02:00 Pakistan time, one per day (`backup.nightly:<day>`). A server that was off at 02:00 catches up when it starts.
 *  - `backup.manual`       the run behind `POST /backups/run` (`backup.manual:<uuid>`), created by the request, not by a timer.
 *  - `backup.restore_test` the automatic restore check, 03:00 on the 2nd of each month (`backup.restore_test:<YYYY-MM>`), and the one a
 *                          person asks for (`backup.restore_test.manual:<uuid>`).
 *  - `backup.offsite_retry` once an hour while the off-site copy is set up and something is waiting (`backup.offsite_retry:<hour>`):
 *                          recent copies without a verified copy on the second server, and removals retention could not finish there.
 *
 * The handlers are registered always (a job row that exists must have a handler). The TIMERS are armed only when background work is on
 * (OUTBOX_DISPATCH_INTERVAL_MS above 0, which the tests switch off) AND BACKUP_ENABLED is true, the pattern of the monthly scorecards.
 * On start-up and every hour the server makes sure today's nightly job and this month's restore check exist. Tests call the handlers.
 */
@Injectable()
export class BackupJobs implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('BackupJobs');
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly jobs: JobRunner,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
    private readonly backups: BackupService,
    private readonly tester: RestoreTesterService,
    @Optional() @Inject(BackupOffsiteService) private readonly offsite?: BackupOffsiteService | null,
  ) {}

  onModuleInit(): void {
    this.jobs.register(BACKUP_NIGHTLY_JOB, async () => {
      await this.backups.runScheduled();
    });
    this.jobs.register(BACKUP_MANUAL_JOB, async (payload) => {
      await this.backups.handleManualJob(payload);
    });
    this.jobs.register(BACKUP_RESTORE_TEST_JOB, async () => {
      await this.tester.handleJob();
    });
    const offsite = this.offsite;
    if (offsite) {
      // with background work on this only starts the transfer, so a long one never holds the job runner
      this.jobs.register(BACKUP_OFFSITE_RETRY_JOB, async () => {
        await offsite.startRetry();
      });
    }
  }

  /** Makes sure the jobs exist when the server starts and every hour after, when background work and backups are both on. Never throws. */
  onApplicationBootstrap(): void {
    if (!backupJobsArmed(this.env)) return;
    const ensure = () => this.ensureScheduled().catch((error) => this.logger.error(`Could not schedule the backup jobs: ${(error as Error).name}`));
    void ensure();
    this.timer = setInterval(() => void ensure(), ENSURE_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** True while the hourly timer exists (tests look at it). */
  get armed(): boolean {
    return this.timer !== null;
  }

  /**
   * Creates today's nightly job (due 02:00 Pakistan time, or at once when that moment has passed) and this month's restore check (due 03:00
   * on the 2nd) when they do not exist yet. The restore check is not created while there is no copy to check, so a month is not used up
   * before the first backup. When the off-site copy is set up and something is waiting for it, this hour's retry job is created too (due
   * at once). Does nothing when backups are switched off. Returns how many jobs it created.
   */
  async ensureScheduled(): Promise<number> {
    if (this.env.BACKUP_ENABLED !== true) return 0;
    const now = this.clock.now();
    let created = 0;
    const nightly = nightlyJobToArm(now);
    if (await this.jobs.scheduleOnce(BACKUP_NIGHTLY_JOB, nightly.dedupeKey, nightly.runAt, { day: nightly.day }, null)) created++;
    const month = pkMonthOf(now);
    const runAt = restoreTestRunAt(month);
    if (runAt.getTime() > now.getTime() || (await this.tester.hasCopy())) {
      if (await this.jobs.scheduleOnce(BACKUP_RESTORE_TEST_JOB, restoreTestJobKey(month), runAt, { month }, null)) created++;
    }
    if (this.offsite?.isConfigured() && (await this.offsite.hasPendingWork())) {
      if (await this.jobs.scheduleOnce(BACKUP_OFFSITE_RETRY_JOB, offsiteRetryJobKey(now), now, {}, null)) created++;
    }
    return created;
  }
}
