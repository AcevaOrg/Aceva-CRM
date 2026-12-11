/**
 * Small decisions about how the backup is configured and when its timers run (Module 12). Pure.
 */

/** The part of the environment that decides whether the backup's timers run. */
export interface BackupTimerEnv {
  OUTBOX_DISPATCH_INTERVAL_MS: number;
  BACKUP_ENABLED: boolean;
}

/**
 * The nightly backup, the monthly restore check and the hourly "make sure the jobs exist" timer are armed only when background work is on
 * (OUTBOX_DISPATCH_INTERVAL_MS above 0, which the automated tests switch off, RECONCILIATION B14) AND backups are switched on. A computer
 * with backups off never starts a timer and never writes a backup.
 */
export function backupJobsArmed(env: BackupTimerEnv): boolean {
  return env.OUTBOX_DISPATCH_INTERVAL_MS > 0 && env.BACKUP_ENABLED === true;
}

/** How often the server makes sure today's nightly job and this month's restore check exist. */
export const ENSURE_EVERY_MS = 3_600_000;

/** The job types on the one JobRunner. */
export const BACKUP_NIGHTLY_JOB = 'backup.nightly';
export const BACKUP_MANUAL_JOB = 'backup.manual';
export const BACKUP_RESTORE_TEST_JOB = 'backup.restore_test';
/** The hourly retry of the off-site copy (sends copies that are not on the second server yet, finishes removals there). */
export const BACKUP_OFFSITE_RETRY_JOB = 'backup.offsite_retry';

/** One retry job per hour: "backup.offsite_retry:2026-11-26T09" (UTC hour). */
export function offsiteRetryJobKey(now: Date): string {
  if (Number.isNaN(now.getTime())) throw new RangeError('Not a valid time');
  return `${BACKUP_OFFSITE_RETRY_JOB}:${now.toISOString().slice(0, 13)}`;
}

/** The first eight characters of a run id: the "reference" shown in audit rows and logs (never the whole id). */
export function runRef(runId: string): string {
  return runId.toLowerCase().replace(/-/g, '').slice(0, 8);
}
