import { z } from 'zod';
import { BACKUP_KINDS, empIdSchema } from './events';

/**
 * Module 12 contracts: backups (status, run now, restore test record, the run and restore-test rows).
 *
 * Owner: the Module 12 contracts task. Other tracks read this file; they never edit it. Design: `m12-design.md` sections 3.4, 5.2 and
 * 6.5 (as changed by RECONCILIATION A.14, B14 and B15), the mock `BackupStatus` of `frontend/src/features/system/types.ts` (the
 * screens' contract) plus two fields: `configured` and `offsite`. The last backup and the last restore test can be missing.
 *
 * Names exported here must not clash with another contracts file: every name starts with `Backup` / `backup` / `BACKUP_`. The two
 * kinds of copy (`daily`, `monthly`) are defined once, in events.ts (`BACKUP_KINDS`, the kinds of the `backup.completed` event).
 *
 * What these views may show: sizes, times, counts and the folder the copies are stored in. Never a key, a key id, a connection
 * string, the path of a single file or a checksum: no route downloads a backup or shows the key (plan 16, "nobody through the app").
 */

// ----------------------------------------------------------------------------------------------------------------- constants

/** The copies the plan keeps: 30 daily and 12 monthly. Fixed in the rules, not settings. */
export const BACKUP_DAILY_KEPT = 30;
export const BACKUP_MONTHLY_KEPT = 12;
/** The status lists the newest 7 runs and the newest 6 restore tests. */
export const BACKUP_RECENT_RUNS = 7;
export const BACKUP_RECENT_RESTORE_TESTS = 6;

/** Who started a run: the nightly job or a person pressing "Back up now". */
export const BACKUP_TRIGGERS = ['scheduled', 'manual'] as const;
export const backupTriggerSchema = z.enum(BACKUP_TRIGGERS);
export type BackupTrigger = z.infer<typeof backupTriggerSchema>;

/** `backup_runs.status`. */
export const BACKUP_RUN_STATUSES = ['running', 'succeeded', 'failed'] as const;
export const backupRunStatusSchema = z.enum(BACKUP_RUN_STATUSES);
export type BackupRunStatus = z.infer<typeof backupRunStatusSchema>;

/** `automatic` = the monthly check the server runs by itself, `manual` = a person recorded a real restore on a test server. */
export const BACKUP_RESTORE_TEST_KINDS = ['automatic', 'manual'] as const;
export const backupRestoreTestKindSchema = z.enum(BACKUP_RESTORE_TEST_KINDS);
export type BackupRestoreTestKind = z.infer<typeof backupRestoreTestKindSchema>;

/** The kinds of copy (events.ts): the nightly one, and the first successful one of a month, which is kept longer. */
export const backupKindSchema = z.enum(BACKUP_KINDS);
export type BackupKindName = z.infer<typeof backupKindSchema>;

/** A recorded restore test: 3 to 500 characters of note, 0 to 600 minutes. */
export const BACKUP_NOTE_MIN = 3;
export const BACKUP_NOTE_MAX = 500;
export const BACKUP_RESTORE_TEST_MAX_MINUTES = 600;
/** The longest folder or place text shown on the screen. */
export const BACKUP_LOCATION_MAX = 300;
/** The longest text of a failed off-site copy (the server only ever sends one of its own fixed sentences). */
export const BACKUP_OFFSITE_ERROR_MAX = 300;

/** The error codes of the backup routes that are not the generic validation answer (all 409). */
export const BACKUP_ERROR_CODES = ['backup_running', 'backup_not_configured', 'run_not_restorable'] as const;
export const backupErrorCodeSchema = z.enum(BACKUP_ERROR_CODES);
export type BackupErrorCode = z.infer<typeof backupErrorCodeSchema>;

// ------------------------------------------------------------------------------------------------------------ small helpers

/** Control characters, line and paragraph separators, zero-width marks and the characters that flip the writing direction. */
function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f)) return true;
    if (c >= 0x200b && c <= 0x200f) return true;
    if (c === 0x2028 || c === 0x2029 || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff) return true;
  }
  return false;
}
const NO_CONTROL = { message: 'Remove line breaks and other control characters' };

const isoTime = z.iso.datetime();
const count = z.number().int().min(0);

/** The person behind a restore test: an Emp-ID, or "system" for the automatic check. */
const backupActorSchema = z.union([empIdSchema, z.literal('system')]);

// ------------------------------------------------------------------------------------------------------------------ requests

/** A body that must be empty. A missing body counts as `{}`. */
const emptyBody = z.strictObject({}).default({});

/** `POST /backups/run` (permission `backup.manage`): start a backup now. Answers 202 with the run's id. */
export const backupRunRequestSchema = emptyBody;
export type BackupRunRequest = z.infer<typeof backupRunRequestSchema>;

/**
 * `POST /backups/restore-tests/verify` (permission `backup.manage`): run the automatic check on the newest good copy now. Answers 202
 * with the job's name.
 */
export const backupVerifyRequestSchema = emptyBody;
export type BackupVerifyRequest = z.infer<typeof backupVerifyRequestSchema>;

/**
 * `POST /backups/restore-tests` (permission `backup.manage`): a Director or CTO records that a real restore was tried on a test
 * server. `runId` is the copy that was restored (default: the newest good one). Answers 201 with the new test row.
 */
export const backupRestoreTestRequestSchema = z.strictObject({
  runId: z.uuid().optional(),
  ok: z.boolean(),
  durationMin: z.number().int().min(0).max(BACKUP_RESTORE_TEST_MAX_MINUTES),
  note: z
    .string()
    .trim()
    .min(BACKUP_NOTE_MIN, `Please write what you checked (at least ${BACKUP_NOTE_MIN} characters)`)
    .max(BACKUP_NOTE_MAX)
    .refine((v) => !hasControlCharacter(v), NO_CONTROL),
});
export type BackupRestoreTestRequest = z.infer<typeof backupRestoreTestRequestSchema>;

// ------------------------------------------------------------------------------------------------------------------ views

/**
 * One run in the list of recent runs (the mock's `BackupRun` plus the trigger and the status). `kind` is `monthly` for the first
 * good run of a Pakistan month. `ok` is `status === 'succeeded'`; a run that is still going has `ok` false and a duration of 0.
 */
export const backupRunRowViewSchema = z
  .strictObject({
    id: z.uuid(),
    /** When the run started (UTC, ISO 8601). */
    at: isoTime,
    kind: backupKindSchema,
    trigger: backupTriggerSchema,
    status: backupRunStatusSchema,
    /** The size of the encrypted copy (database and files) in megabytes. */
    sizeMb: z.number().min(0).max(10_000_000),
    ok: z.boolean(),
    durationMin: z.number().min(0).max(100_000),
  })
  .superRefine((v, ctx) => {
    if (v.ok !== (v.status === 'succeeded')) ctx.addIssue({ code: 'custom', path: ['ok'], message: 'ok is true exactly when the run succeeded' });
  });
export type BackupRunRowView = z.infer<typeof backupRunRowViewSchema>;

/**
 * What the automatic check looked at (design 5.2). `tocEntries` is the table-of-contents size `pg_restore --list` reported (null when
 * that step did not run), `restoredToScratch` is true only when the optional scratch database was used, `auditChainOk` is the chain
 * check on that restored copy (null when no restore ran). `filesOk` is the file archive's checksum check.
 */
export const backupRestoreChecksSchema = z.strictObject({
  decrypted: z.boolean(),
  sha256: z.boolean(),
  tocEntries: count.nullable(),
  filesOk: z.boolean().optional(),
  restoredToScratch: z.boolean(),
  auditChainOk: z.boolean().nullable(),
});
export type BackupRestoreChecks = z.infer<typeof backupRestoreChecksSchema>;

/**
 * One restore test (the mock's `RestoreTest`). `by` is the Emp-ID of the person who recorded it, or "system" for the automatic
 * check, and `kind` says which it is. The automatic check lists what it looked at in `checks`; a person's record has `checks` null.
 */
export const backupRestoreTestViewSchema = z
  .strictObject({
    at: isoTime,
    ok: z.boolean(),
    by: backupActorSchema,
    durationMin: z.number().int().min(0).max(BACKUP_RESTORE_TEST_MAX_MINUTES),
    note: z
      .string()
      .min(BACKUP_NOTE_MIN)
      .max(BACKUP_NOTE_MAX)
      .refine((v) => !hasControlCharacter(v), NO_CONTROL),
    kind: backupRestoreTestKindSchema,
    checks: backupRestoreChecksSchema.nullable(),
  })
  .superRefine((v, ctx) => {
    if ((v.kind === 'automatic') !== (v.by === 'system')) ctx.addIssue({ code: 'custom', path: ['by'], message: 'An automatic check is by "system"; a manual record is by a person' });
    if (v.kind === 'manual' && v.checks !== null) ctx.addIssue({ code: 'custom', path: ['checks'], message: 'A manual record has no automatic checks' });
  });
export type BackupRestoreTestView = z.infer<typeof backupRestoreTestViewSchema>;

/** The fields of the status the home widget also uses (see `backupSummaryViewSchema`). */
const statusHeadShape = {
  /** False when backups are switched off or the key is missing: the screen says so and nothing is scheduled. */
  configured: z.boolean(),
  /**
   * True only when the newest successful backup is somewhere else too: its copy on the second server was checked (or the backup store
   * itself is off-site). False means the screen says it is not off-site.
   */
  offsite: z.boolean(),
  /** When the newest finished run started (null when none has finished); `ok` says whether that run worked. */
  lastBackupAt: isoTime.nullable(),
  ok: z.boolean(),
  /** The next 02:00 Pakistan time; null when nothing is scheduled (not configured). */
  nextBackupAt: isoTime.nullable(),
  dailyCopies: count,
  monthlyCopies: count,
  /** A run is going on now: the screen polls the status every few seconds while this is true. */
  running: z.boolean(),
};

/**
 * `GET /backups/status` (permission `backup.view`; the screen polls it, so it never keeps a session alive). `location` is the folder
 * or place the copies go to (a description, never a file path of one copy). `dailyKept` and `monthlyKept` are the plan's 30 and 12.
 * The off-site copy (the second server): `offsiteConfigured` says whether it is set up, `offsiteCopiedAt` when the copy of the newest
 * successful backup was checked there, and `offsiteError` why the newest attempt for that backup failed (a fixed sentence, never the
 * address, a path or a secret). Neither set while it is set up: "not off-site yet".
 */
export const backupStatusViewSchema = z
  .strictObject({
    ...statusHeadShape,
    offsiteConfigured: z.boolean(),
    offsiteCopiedAt: isoTime.nullable(),
    offsiteError: z
      .string()
      .min(1)
      .max(BACKUP_OFFSITE_ERROR_MAX)
      .refine((v) => !hasControlCharacter(v), NO_CONTROL)
      .nullable(),
    location: z.string().min(1).max(BACKUP_LOCATION_MAX),
    encrypted: z.literal(true),
    dailyKept: z.literal(BACKUP_DAILY_KEPT),
    monthlyKept: z.literal(BACKUP_MONTHLY_KEPT),
    recent: z.array(backupRunRowViewSchema).max(BACKUP_RECENT_RUNS),
    lastRestoreTest: backupRestoreTestViewSchema.nullable(),
    restoreTests: z.array(backupRestoreTestViewSchema).max(BACKUP_RECENT_RESTORE_TESTS),
  })
  .superRefine((v, ctx) => {
    if (v.lastBackupAt === null && v.ok) ctx.addIssue({ code: 'custom', path: ['ok'], message: 'Nothing has been backed up yet, so ok is false' });
    if (v.offsiteCopiedAt !== null && (!v.offsite || !v.offsiteConfigured)) ctx.addIssue({ code: 'custom', path: ['offsiteCopiedAt'], message: 'A checked off-site copy means the off-site copy is set up and offsite is true' });
    if (v.offsiteError !== null && (v.offsite || !v.offsiteConfigured)) ctx.addIssue({ code: 'custom', path: ['offsiteError'], message: 'An off-site error means the off-site copy is set up and the newest backup is not off-site' });
    if (v.lastRestoreTest !== null && v.restoreTests.length === 0) ctx.addIssue({ code: 'custom', path: ['restoreTests'], message: 'The last restore test is the first of the list' });
    if (v.lastRestoreTest === null && v.restoreTests.length > 0) ctx.addIssue({ code: 'custom', path: ['lastRestoreTest'], message: 'There are restore tests, so there is a last one' });
  });
export type BackupStatusView = z.infer<typeof backupStatusViewSchema>;

/** The compact part of the status that the Home `backup` widget shows. */
export const backupSummaryViewSchema = z.strictObject({
  ...statusHeadShape,
  lastRestoreTest: z.strictObject({ at: isoTime, ok: z.boolean() }).nullable(),
});
export type BackupSummaryView = z.infer<typeof backupSummaryViewSchema>;

/** `POST /backups/run` answers 202 with this: the run starts at once and the screen polls the status. */
export const backupRunAcceptedViewSchema = z.strictObject({ runId: z.uuid() });
export type BackupRunAcceptedView = z.infer<typeof backupRunAcceptedViewSchema>;

/** `POST /backups/restore-tests/verify` answers 202 with the name of the job that does the check. */
export const backupVerifyAcceptedViewSchema = z.strictObject({ jobId: z.string().min(1).max(120) });
export type BackupVerifyAcceptedView = z.infer<typeof backupVerifyAcceptedViewSchema>;
