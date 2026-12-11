/**
 * Names, keys and times of the audit chain jobs (Module 12). Pure: no Nest, no Prisma, no database.
 *
 *   audit.chain         every 60 seconds: link the audit rows written since the last run into the chain. One rolling `scheduled_jobs`
 *                       row (a constant dedupe key) that every server re-arms once a minute; the claim in the job runner and the
 *                       advisory lock inside the service make sure it runs once at a time. Never one row per minute.
 *   audit.chain_check   01:45 Pakistan time every night: chain what is pending, then verify the whole chain (before the 02:00 backup,
 *                       so the backup manifest carries a verified head). One job per Pakistan day (`scheduleOnce`).
 *
 * Job type names never change once deployed.
 */
import { addDays, pkDate, pkInstant } from '../../common/pakistan-time';

export const AUDIT_CHAIN_JOB = 'audit.chain';
export const AUDIT_CHAIN_JOB_KEY = 'audit.chain:rolling';
export const AUDIT_CHAIN_CHECK_JOB = 'audit.chain_check';

/** How often a server re-arms the chaining job. */
export const AUDIT_CHAIN_EVERY_MS = 60_000;
/** How often a server makes sure the nightly check jobs exist (start-up and hourly, as the other monthly and daily jobs do). */
export const AUDIT_CHECK_ENSURE_EVERY_MS = 3_600_000;

/** 01:45 Pakistan time, in minutes after midnight. */
export const AUDIT_CHECK_MINUTE_OF_DAY = 105;

/** Most rows one chaining transaction links (the transaction stays short, the log can have millions of rows). */
export const AUDIT_CHAIN_BATCH_MAX = 5000;

/**
 * The advisory-lock number of the chain. `pg_try_advisory_xact_lock` on it is taken at the start of every chaining transaction: a
 * second run at the same moment (another server, a manual run, the nightly check) skips instead of waiting or forking the chain.
 */
export const AUDIT_CHAIN_LOCK_KEY = 727001;

/** The fast run (every minute) looks only at rows written within this long before the newest chained row; the nightly run looks at all. */
export const AUDIT_CHAIN_LOOKBACK_MS = 2 * 86_400_000;
/** How many of the newest chain entries the fast run uses to find the newest chained time. */
export const AUDIT_CHAIN_LOOKBACK_ENTRIES = 500;

export const auditChainCheckKey = (day: string): string => `${AUDIT_CHAIN_CHECK_JOB}:${day}`;

/** When the check of a Pakistan day is due: 01:45 that day. */
export function auditChainCheckRunAt(day: string): Date {
  return pkInstant(day, AUDIT_CHECK_MINUTE_OF_DAY);
}

/**
 * The days whose check job a server makes sure exists: today and tomorrow (Pakistan days). Today's job is created at once, due now, when
 * its moment has passed (the server was down at 01:45: the check catches up); an older missed day is never made up for, because the
 * check of the next night covers the whole chain anyway.
 */
export function auditChainCheckDaysToEnsure(now: Date): string[] {
  const today = pkDate(now);
  return [today, addDays(today, 1)];
}
