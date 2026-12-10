/**
 * The rules of the backup (Module 12, design 4.2 and 6.5). Pure, no Nest and no database; every time rule is in Pakistan time
 * (UTC+5, no daylight saving; `common/pakistan-time.ts`).
 *
 *  - What counts as a successful run, and which copies exist.
 *  - Retention: 30 daily copies and 12 monthly copies; which copies to prune. A monthly copy is the first successful run of a Pakistan month.
 *  - When things run: the nightly backup at 02:00, the monthly restore test at 03:00 on the 2nd.
 *  - The words and flags the Backups screen shows (configured, off-site, restore test due, last backup healthy).
 *  - The names of the stored objects.
 */
import { DAY_PATTERN, MONTH_PATTERN, addDays, monthOf, pkDate, pkInstant } from '../../common/pakistan-time';

export const DAILY_KEPT = 30;
export const MONTHLY_KEPT = 12;
/** 02:00 and 03:00 in minutes after midnight (Pakistan time). */
export const NIGHTLY_MINUTE_OF_DAY = 2 * 60;
export const RESTORE_TEST_MINUTE_OF_DAY = 3 * 60;
export const RESTORE_TEST_DAY_OF_MONTH = 2;
/** A restore test is due when no test passed in this many days. */
export const RESTORE_TEST_DUE_DAYS = 35;
/** A run that started less than this long ago and has not finished is still running; an older one is a dead run. */
export const RUN_STALE_AFTER_MS = 2 * 60 * 60 * 1000;
/** The last successful backup is overdue after this many hours (a nightly run plus two hours of grace). */
export const BACKUP_OVERDUE_HOURS = 26;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export type BackupRunStatus = 'running' | 'succeeded' | 'failed';
export type BackupRunTrigger = 'scheduled' | 'manual';
export type BackupKind = 'daily' | 'monthly';

/** What the rules need to know about one row of `backup_runs`. */
export interface BackupRunFact {
  id: string;
  status: BackupRunStatus;
  isMonthly: boolean;
  startedAt: Date;
  finishedAt: Date | null;
  /** When retention removed the copy; null while the copy exists. */
  prunedAt: Date | null;
  /** The database object, its checksum and the key id: all set on a succeeded run (the database CHECK says so). */
  dbRef: string | null;
  dbSha256: string | null;
  keyId: string | null;
}

/** The Pakistan month ("2026-11") of an instant. */
export function pkMonthOf(instant: Date): string {
  return monthOf(pkDate(instant));
}

// ---------- what counts ----------

/**
 * A successful run: status succeeded, finished, and the three things a restore needs are recorded (the database object, its SHA-256 and
 * the key id). A failed or running run is never a copy. (Pruned or not: pruning removes the copy, not the fact that it succeeded.)
 */
export function isSuccessfulRun(run: BackupRunFact): boolean {
  return run.status === 'succeeded' && run.finishedAt !== null && !!run.dbRef && !!run.dbSha256 && !!run.keyId;
}

/** A copy that exists now: a successful run that was not pruned. */
export function isCopy(run: BackupRunFact): boolean {
  return isSuccessfulRun(run) && run.prunedAt === null;
}

/** "daily" or "monthly", as the screen shows a run. */
export function backupKind(run: Pick<BackupRunFact, 'isMonthly'>): BackupKind {
  return run.isMonthly ? 'monthly' : 'daily';
}

/**
 * True when no EARLIER successful run exists in the same Pakistan month: the first successful backup of a month is kept as the monthly
 * copy. A catch-up run on the 2nd, when the 1st had no successful run, is the monthly copy. Pruned runs still count as earlier runs.
 */
export function isMonthlyCopy(runs: readonly BackupRunFact[], startedAt: Date): boolean {
  const month = pkMonthOf(startedAt);
  return !runs.some((run) => isSuccessfulRun(run) && run.startedAt.getTime() < startedAt.getTime() && pkMonthOf(run.startedAt) === month);
}

// ---------- retention ----------

const byStart = (a: BackupRunFact, b: BackupRunFact): number => a.startedAt.getTime() - b.startedAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export interface RetentionPlan {
  /** Ids of the copies to keep, oldest first. */
  keep: string[];
  /** Ids of the copies to remove, oldest first. */
  prune: string[];
}

/**
 * Which copies to keep and which to remove.
 *  - Keep every copy started in the last 30 Pakistan days (today and the 29 days before it).
 *  - Keep the 12 newest monthly copies.
 *  - Always keep the newest copy, however old: the last backup is never thrown away.
 *  - Failed and running runs are never copies, so they are in neither list; neither are runs that were already pruned.
 * The order of `runs` does not matter.
 */
export function selectCopiesToKeep(runs: readonly BackupRunFact[], now: Date): RetentionPlan {
  const copies = runs.filter(isCopy).sort(byStart);
  const firstDailyDay = addDays(pkDate(now), -(DAILY_KEPT - 1));
  const keep = new Set<string>();
  for (const copy of copies) if (pkDate(copy.startedAt) >= firstDailyDay) keep.add(copy.id);
  for (const copy of copies.filter((c) => c.isMonthly).slice(-MONTHLY_KEPT)) keep.add(copy.id);
  if (copies.length > 0) keep.add(copies[copies.length - 1].id);
  return { keep: copies.filter((c) => keep.has(c.id)).map((c) => c.id), prune: copies.filter((c) => !keep.has(c.id)).map((c) => c.id) };
}

export interface CopyCounts {
  dailyCopies: number;
  dailyKept: number;
  monthlyCopies: number;
  monthlyKept: number;
}

/** The numbers on the screen: copies in the daily window, monthly copies kept, and the plan's limits (30 and 12). */
export function copyCounts(runs: readonly BackupRunFact[], now: Date): CopyCounts {
  const copies = runs.filter(isCopy);
  const firstDailyDay = addDays(pkDate(now), -(DAILY_KEPT - 1));
  return {
    dailyCopies: copies.filter((copy) => pkDate(copy.startedAt) >= firstDailyDay).length,
    dailyKept: DAILY_KEPT,
    monthlyCopies: Math.min(MONTHLY_KEPT, copies.filter((copy) => copy.isMonthly).length),
    monthlyKept: MONTHLY_KEPT,
  };
}

// ---------- time ----------

function assertDay(day: string): void {
  if (!DAY_PATTERN.test(day)) throw new RangeError(`Not a day in the form YYYY-MM-DD: ${day}`);
}

function assertMonth(month: string): void {
  if (!MONTH_PATTERN.test(month)) throw new RangeError(`Not a month in the form YYYY-MM: ${month}`);
}

/** The instant of the nightly backup of a Pakistan day: 02:00. */
export function nightlyRunAt(day: string): Date {
  assertDay(day);
  return pkInstant(day, NIGHTLY_MINUTE_OF_DAY);
}

/** The next nightly backup strictly after `now`. */
export function nextBackupAt(now: Date): Date {
  const today = nightlyRunAt(pkDate(now));
  return today.getTime() > now.getTime() ? today : nightlyRunAt(addDays(pkDate(now), 1));
}

/** The job key (and the `backup_runs.dedupe_key`) of the nightly run of a Pakistan day. */
export function nightlyJobKey(day: string): string {
  assertDay(day);
  return `backup.nightly:${day}`;
}

/** The job key of a manual run. */
export function manualJobKey(runId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId)) throw new RangeError('A manual run is named by a UUID');
  return `backup.manual:${runId.toLowerCase()}`;
}

/**
 * The nightly job the hourly "make sure it exists" check arms: today's (Pakistan day). When 02:00 has already passed it is due at once,
 * so a server that was off at 02:00 catches up; the day's key makes sure it runs only once.
 */
export function nightlyJobToArm(now: Date): { day: string; runAt: Date; dedupeKey: string } {
  const day = pkDate(now);
  return { day, runAt: nightlyRunAt(day), dedupeKey: nightlyJobKey(day) };
}

/** The instant of the automatic restore test of a month: 03:00 on the 2nd. */
export function restoreTestRunAt(month: string): Date {
  assertMonth(month);
  return pkInstant(`${month}-0${RESTORE_TEST_DAY_OF_MONTH}`, RESTORE_TEST_MINUTE_OF_DAY);
}

/** The job key of the automatic restore test of a month. */
export function restoreTestJobKey(month: string): string {
  assertMonth(month);
  return `backup.restore_test:${month}`;
}

/** The next automatic restore test strictly after `now`. */
export function nextRestoreTestAt(now: Date): Date {
  let month = pkMonthOf(now);
  for (let guard = 0; guard < 3; guard++) {
    const at = restoreTestRunAt(month);
    if (at.getTime() > now.getTime()) return at;
    const [year, number] = month.split('-').map(Number);
    month = number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`;
  }
  throw new Error('No restore test date found');
}

// ---------- restore tests ----------

export interface RestoreTestFact {
  testedAt: Date;
  ok: boolean;
  kind: 'automatic' | 'manual';
}

/** True when no test PASSED in the last 35 days (exactly 35 days ago still counts). */
export function restoreTestDue(tests: readonly RestoreTestFact[], now: Date): boolean {
  return !tests.some((test) => test.ok && now.getTime() - test.testedAt.getTime() <= RESTORE_TEST_DUE_DAYS * DAY_MS);
}

export type RestoreTestState = 'never' | 'ok' | 'failed' | 'due';

function agoText(from: Date, now: Date): string {
  const days = Math.max(0, Math.floor((now.getTime() - from.getTime()) / DAY_MS));
  return days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
}

/**
 * The status word of the restore test on the screen. The newest test decides: a failed one is `failed` until a later one passes. A passed
 * newest test is `ok` while it is at most 35 days old, otherwise `due`. No test at all is `never`.
 */
export function restoreTestStatus(tests: readonly RestoreTestFact[], now: Date): { state: RestoreTestState; word: string } {
  if (tests.length === 0) return { state: 'never', word: 'No restore test has been recorded yet' };
  const newest = [...tests].sort((a, b) => b.testedAt.getTime() - a.testedAt.getTime())[0];
  if (!newest.ok) return { state: 'failed', word: `The last restore test failed (${agoText(newest.testedAt, now)})` };
  if (restoreTestDue(tests, now)) return { state: 'due', word: `A restore test is due: the last one passed ${agoText(newest.testedAt, now)}` };
  return { state: 'ok', word: `The last restore test passed ${agoText(newest.testedAt, now)}` };
}

// ---------- the state of the runs ----------

/** The newest successful run's start, or null. */
export function lastSuccessAt(runs: readonly BackupRunFact[]): Date | null {
  const successes = runs.filter(isSuccessfulRun).sort(byStart);
  return successes.length > 0 ? successes[successes.length - 1].startedAt : null;
}

/** True while a run that started less than two hours ago has not finished. An older unfinished run is a dead run and does not block a new one. */
export function isRunInProgress(runs: readonly BackupRunFact[], now: Date): boolean {
  return runs.some((run) => run.status === 'running' && now.getTime() - run.startedAt.getTime() < RUN_STALE_AFTER_MS);
}

/** A new run may start unless one is in progress (`backup_running`). */
export function canStartRun(runs: readonly BackupRunFact[], now: Date): { ok: true } | { ok: false; reason: 'backup_running' } {
  return isRunInProgress(runs, now) ? { ok: false, reason: 'backup_running' } : { ok: true };
}

export type BackupHealthState = 'never' | 'ok' | 'failed' | 'overdue';

/**
 * Is the backup healthy? The newest FINISHED run decides: failed gives `failed`; a success older than 26 hours gives `overdue`; a recent
 * success gives `ok`; no finished run gives `never`. `ok` is true only for `ok`.
 */
export function backupHealth(runs: readonly BackupRunFact[], now: Date): { state: BackupHealthState; ok: boolean; word: string } {
  const finished = runs.filter((run) => run.status !== 'running').sort(byStart);
  if (finished.length === 0) return { state: 'never', ok: false, word: 'No backup has run yet' };
  const newest = finished[finished.length - 1];
  if (!isSuccessfulRun(newest)) return { state: 'failed', ok: false, word: 'The last backup failed' };
  if (now.getTime() - newest.startedAt.getTime() > BACKUP_OVERDUE_HOURS * HOUR_MS) return { state: 'overdue', ok: false, word: `The last backup is more than ${BACKUP_OVERDUE_HOURS} hours old` };
  return { state: 'ok', ok: true, word: `The last backup succeeded (${agoText(newest.startedAt, now)})` };
}

// ---------- flags of the screen ----------

export interface BackupFlagsInput {
  /** BACKUP_ENABLED. */
  enabled: boolean;
  /** BACKUP_ENCRYPTION_KEY is set (and valid). */
  hasKey: boolean;
  /** `target.describe().offsite`. */
  targetOffsite: boolean;
}

/**
 * `configured`: backups are switched on and the key is there; only then can a run start. `offsite`: configured AND the target is
 * somewhere else; a folder on this server is never off-site. `storageWord` is what the screen says.
 */
export function backupFlags(input: BackupFlagsInput): { configured: boolean; offsite: boolean; storageWord: string } {
  const configured = input.enabled && input.hasKey;
  const offsite = configured && input.targetOffsite;
  const storageWord = !configured ? 'Not set up: backups are switched off or the key is missing' : offsite ? 'Stored off-site' : 'Stored on this server, not off-site';
  return { configured, offsite, storageWord };
}

// ---------- names of the stored objects ----------

export type BackupObjectKind = 'db' | 'files' | 'manifest';

const OBJECT_NAMES: Record<BackupObjectKind, { folder: string; prefix: string; suffix: string }> = {
  db: { folder: 'db', prefix: 'aceva-db', suffix: 'pgdump.enc' },
  files: { folder: 'files', prefix: 'aceva-files', suffix: 'acvarc.enc' },
  manifest: { folder: 'manifest', prefix: 'aceva-manifest', suffix: 'json' },
};

function stamp(instant: Date): string {
  return instant.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/** The key of one object of a run: "db/aceva-db-20261120T210000Z-0b1c3a52.pgdump.enc". The start time is in UTC; 8 characters of the run id tell runs apart. */
export function backupObjectKey(kind: BackupObjectKind, runId: string, startedAt: Date): string {
  const short = runId.toLowerCase().replace(/-/g, '').slice(0, 8);
  if (!/^[0-9a-f]{8}$/.test(short)) throw new RangeError('A run id starts with 8 hexadecimal characters');
  if (Number.isNaN(startedAt.getTime())) throw new RangeError('Not a valid time');
  const name = OBJECT_NAMES[kind];
  return `${name.folder}/${name.prefix}-${stamp(startedAt)}-${short}.${name.suffix}`;
}

/** Reads a key made by `backupObjectKey`; null for any other key. */
export function parseBackupObjectKey(key: string): { kind: BackupObjectKind; startedAt: Date; runShort: string } | null {
  for (const kind of Object.keys(OBJECT_NAMES) as BackupObjectKind[]) {
    const name = OBJECT_NAMES[kind];
    const match = new RegExp(`^${name.folder}/${name.prefix}-(\\d{4})(\\d{2})(\\d{2})T(\\d{2})(\\d{2})(\\d{2})Z-([0-9a-f]{8})\\.${name.suffix.replace('.', '\\.')}$`).exec(key);
    if (!match) continue;
    const startedAt = new Date(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.000Z`);
    if (Number.isNaN(startedAt.getTime())) return null;
    return { kind, startedAt, runShort: match[7] };
  }
  return null;
}

// ---------- numbers for the screen ----------

/** Whole minutes between two instants, rounded up, at least 0 (a run of 20 seconds is 1 minute). */
export function durationMinutes(startedAt: Date, finishedAt: Date): number {
  return Math.max(0, Math.ceil((finishedAt.getTime() - startedAt.getTime()) / 60_000));
}

/** Megabytes with one decimal (1 MB = 1,048,576 bytes). */
export function sizeMb(bytes: number): number {
  return Math.round((Math.max(0, bytes) / 1_048_576) * 10) / 10;
}
