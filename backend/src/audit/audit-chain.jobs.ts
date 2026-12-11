import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Clock } from '../common/clock';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { JobRunner } from '../jobs/job-runner.service';
import { AuditChainService, type AuditCheckResult, type ChainPendingResult } from './audit-chain.service';
import {
  AUDIT_CHAIN_BATCH_MAX,
  AUDIT_CHAIN_CHECK_JOB,
  AUDIT_CHAIN_EVERY_MS,
  AUDIT_CHAIN_JOB,
  AUDIT_CHAIN_JOB_KEY,
  AUDIT_CHECK_ENSURE_EVERY_MS,
  auditChainCheckDaysToEnsure,
  auditChainCheckKey,
  auditChainCheckRunAt,
} from './rules/audit-schedule';

/**
 * The two jobs of the audit chain, both registered on the ONE `JobRunner` (never a second one):
 *
 *   audit.chain        every 60 seconds: link the audit rows written since the last run into the chain (`chainPending`, the one-minute
 *                      form that looks at the recent rows only). One rolling `scheduled_jobs` row (constant key); each server re-arms it
 *                      once a minute, the job runner's claim runs it once, and the chain's advisory lock makes a second run skip.
 *   audit.chain_check  01:45 Pakistan time every night, before the 02:00 backup: link everything that is pending (all rows, not only the
 *                      recent ones), then verify the whole chain. One job per Pakistan day, never made twice.
 *
 * The timers are armed ONLY when background work is on (`OUTBOX_DISPATCH_INTERVAL_MS > 0`), at application start-up, the pattern of the
 * monthly scorecard job; the tests switch background work off and call `runChain()` and `runNightlyCheck()` themselves. A handler that
 * throws is retried by the job runner with its growing delay and the error is kept on the job row.
 */
@Injectable()
export class AuditChainJobs implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('AuditChainJobs');
  private chainTimer: NodeJS.Timeout | null = null;
  private checkTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly chain: AuditChainService,
    private readonly jobs: JobRunner,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Registers the two job types on the JobRunner. Never throws. */
  onModuleInit(): void {
    this.jobs.register(AUDIT_CHAIN_JOB, async () => {
      await this.runChain();
    });
    this.jobs.register(AUDIT_CHAIN_CHECK_JOB, async () => {
      await this.runNightlyCheck();
    });
  }

  /** Arms the timers, unless background work is off (OUTBOX_DISPATCH_INTERVAL_MS <= 0, as in the tests). Never throws. */
  onApplicationBootstrap(): void {
    if (this.env.OUTBOX_DISPATCH_INTERVAL_MS <= 0) return;
    const chain = () => this.ensureChainJob().catch((error) => this.logger.error(`Could not schedule the audit chain job: ${(error as Error).message}`));
    const checks = () => this.ensureCheckJobs().catch((error) => this.logger.error(`Could not schedule the nightly audit check: ${(error as Error).message}`));
    void chain();
    void checks();
    this.chainTimer = setInterval(() => void chain(), AUDIT_CHAIN_EVERY_MS);
    this.checkTimer = setInterval(() => void checks(), AUDIT_CHECK_ENSURE_EVERY_MS);
    this.chainTimer.unref();
    this.checkTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.chainTimer) clearInterval(this.chainTimer);
    if (this.checkTimer) clearInterval(this.checkTimer);
  }

  /** (Re-)arms the rolling chain job, due now. `schedule` upserts the one row of the constant key, so there is never more than one. */
  async ensureChainJob(): Promise<void> {
    await this.jobs.schedule(AUDIT_CHAIN_JOB, AUDIT_CHAIN_JOB_KEY, this.clock.now(), {}, null);
  }

  /** Makes sure the check jobs of today and tomorrow exist (today's is due now when 01:45 has passed: it catches up). Returns how many it created. */
  async ensureCheckJobs(): Promise<number> {
    let created = 0;
    for (const day of auditChainCheckDaysToEnsure(this.clock.now())) {
      if (await this.jobs.scheduleOnce(AUDIT_CHAIN_CHECK_JOB, auditChainCheckKey(day), auditChainCheckRunAt(day), { day }, null)) created++;
    }
    return created;
  }

  /** The handler of `audit.chain`. */
  runChain(): Promise<ChainPendingResult> {
    return this.chain.chainPending(AUDIT_CHAIN_BATCH_MAX, { recentOnly: true });
  }

  /** The handler of `audit.chain_check`: link everything that is pending (all rows), then verify the whole chain. */
  async runNightlyCheck(): Promise<AuditCheckResult> {
    await this.chain.chainPending(AUDIT_CHAIN_BATCH_MAX);
    return this.chain.verify('job');
  }
}
