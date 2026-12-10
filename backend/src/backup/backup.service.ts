import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { ConflictException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  backupRestoreChecksSchema,
  backupStatusViewSchema,
  type BackupRestoreTestView,
  type BackupRunRowView,
  type BackupStatusView,
} from '@aceva/contracts';
import { AuditService } from '../access/audit.service';
import type { Actor } from '../access/access.types';
import type { RequestInfo } from '../access/decorators';
import { Clock } from '../common/clock';
import { pkDate } from '../common/pakistan-time';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { OutboxService } from '../events/outbox.service';
import { Prisma, type BackupRun } from '../generated/prisma/client';
import { JobRunner } from '../jobs/job-runner.service';
import { PrismaService } from '../prisma/prisma.service';
import { archiveManifestSha256, packFiles } from './backup-archive';
import { DEFAULT_CHUNK_BYTES, encryptStream, keyIdOf, newCryptoStats, parseBackupKey } from './backup-crypto';
import { isInsideFolder, listStorageFiles } from './backup-files';
import { BackupOffsiteService, type OffsiteState } from './backup-offsite.service';
import { AUDIT_ANCHOR_PROVIDER, BACKUP_TARGET_TOKEN, DUMP_SOURCE, type AuditAnchor, type AuditAnchorProvider, type DumpSource } from './backup.tokens';
import type { BackupTarget } from './backup-target';
import { PgToolError } from './pg-dump.runner';
import { BACKUP_MANUAL_JOB, runRef } from './rules/backup-config';
import { BackupServiceError, describeFailure, secretsOf } from './rules/backup-errors';
import { buildManifest, serializeManifest } from './rules/backup-manifest';
import {
  backupFlags,
  backupHealth,
  backupKind,
  backupObjectKey,
  copyCounts,
  durationMinutes,
  isCopy,
  isMonthlyCopy,
  isRunInProgress,
  manualJobKey,
  nextBackupAt,
  nightlyJobKey,
  selectCopiesToKeep,
  sizeMb,
  RUN_STALE_AFTER_MS,
  type BackupKind,
  type BackupRunFact,
  type BackupRunStatus,
  type BackupRunTrigger,
} from './rules/backup-rules';
import { ownObjectsOf } from './rules/own-objects';

export { ownObjectsOf } from './rules/own-objects';

/** One transaction at a time takes this lock to check for a running backup and to insert the new run (see `begin`). */
const LOCK_NAME = 'backup.run';
const TX_OPTIONS = { maxWait: 30_000, timeout: 60_000 };
/** How many of the newest runs the status and the retention look at (a run a night is about 365 a year). */
const RUN_WINDOW = 800;
const RECENT_RUNS = 7;
const RECENT_TESTS = 6;

export type RunRow = BackupRun;

/** What a finished run came to. A failed backup is a result, not an exception: the row, the event and the notice say so. */
export interface RunOutcome {
  /** The run id (a UUID, internal). */
  runId: string;
  status: 'succeeded' | 'failed';
  ok: boolean;
  kind: BackupKind;
  /** Copies that exist in the target after this run (and its pruning). */
  copiesKept: number;
}

/** What a copy came to once its row says "succeeded". */
interface SealedCopy {
  kind: BackupKind;
  /** Size of the two encrypted objects together. */
  bytes: number;
  files: number;
}

export interface PruneResult {
  /** Copies removed now. */
  pruned: number;
  /** Copies that retention wanted to remove but could not (left for the next night). */
  failed: number;
  /** Runs left alone because an object name was not the one this program gives (never deleted). */
  skipped: number;
  /** Copies that exist after the pruning. */
  copiesKept: number;
}

export function toFact(row: Pick<BackupRun, 'id' | 'status' | 'isMonthly' | 'startedAt' | 'finishedAt' | 'prunedAt' | 'dbRef' | 'dbSha256' | 'keyId'>): BackupRunFact {
  return {
    id: row.id,
    status: row.status as BackupRunStatus,
    isMonthly: row.isMonthly,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    prunedAt: row.prunedAt,
    dbRef: row.dbRef,
    dbSha256: row.dbSha256,
    keyId: row.keyId,
  };
}

const FACT_SELECT = { id: true, status: true, isMonthly: true, startedAt: true, finishedAt: true, prunedAt: true, dbRef: true, dbSha256: true, keyId: true } as const;

const backupRunning = (): ConflictException => new ConflictException({ statusCode: 409, code: 'backup_running', message: 'A backup is already running' });
const notConfigured = (): ConflictException =>
  new ConflictException({ statusCode: 409, code: 'backup_not_configured', message: 'Backups are switched off, or the backup key or the backup folder is not set up' });

/**
 * Module 12, part B: the backup.
 *
 * One run = `begin` (a `backup_runs` row, status running, taken under an advisory lock so only one backup runs at a time) and `execute`:
 *   1. a `pg_dump` custom-format dump of the configured database, streamed through AES-256-GCM into the target (the password goes to the
 *      child process only, never to a command line, a log or a row);
 *   2. the uploaded files folder (FILE_STORAGE_ROOT) packed into an archive with a SHA-256 for every file, encrypted the same way;
 *   3. a plain manifest (object names, sizes, checksums, key fingerprint, the audit chain head as the outside anchor);
 *   4. the row is marked succeeded (refs and checksums) or failed (a scrubbed error); the objects of a failed run are removed;
 *   5. retention prunes (30 daily, 12 monthly) only the objects THIS service named, through the target, never anything else;
 *   6. `backup.completed` is emitted (kind, ok, copiesKept: no paths, no secrets);
 *   7. when an off-site copy is set up, the copy is sent to the second server and checked, and what retention removed is removed there
 *      too (`BackupOffsiteService`). A problem there never changes the local backup.
 * The encryption happens before the target, so a target only ever sees encrypted bytes. The key is read on each run and kept in a local
 * variable only; no message, row, event or log ever holds it (`describeFailure` scrubs every failure text).
 */
@Injectable()
export class BackupService {
  private readonly logger = new Logger('Backup');
  /** Runs this process is working on now (a job picked up twice by this process starts nothing the second time). */
  private readonly inFlight = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly jobs: JobRunner,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
    @Inject(BACKUP_TARGET_TOKEN) private readonly target: BackupTarget | null,
    @Inject(DUMP_SOURCE) private readonly dump: DumpSource,
    @Optional() @Inject(AUDIT_ANCHOR_PROVIDER) private readonly anchor?: AuditAnchorProvider | null,
    // named explicitly: the type "X | null" alone gives Nest nothing to look up, and an optional parameter would then stay empty
    @Optional() @Inject(BackupOffsiteService) private readonly offsiteCopies?: BackupOffsiteService | null,
  ) {}

  // ---------- configuration ----------

  /** The backup key, or null when it is not set or not a valid 32-byte key. */
  private readKey(): Buffer | null {
    const text = this.env.BACKUP_ENCRYPTION_KEY;
    if (!text) return null;
    try {
      return parseBackupKey(text);
    } catch {
      return null;
    }
  }

  /**
   * Honest configuration: `configured` is true only when backups are switched on, the key is a valid 32-byte key AND the backup
   * folder is usable (not on drive C:, not the top of a drive). `offsite` here says whether the TARGET is on another machine (a folder
   * on this server never is); whether the newest copy has a second, verified copy off-site is added by `status`.
   */
  configuration(): { configured: boolean; offsite: boolean; enabled: boolean } {
    const flags = backupFlags({ enabled: this.env.BACKUP_ENABLED === true, hasKey: this.readKey() !== null, targetOffsite: this.target?.describe().offsite ?? false });
    const usable = this.target !== null;
    return { configured: flags.configured && usable, offsite: flags.offsite && usable, enabled: this.env.BACKUP_ENABLED === true };
  }

  /** The key and the target, or the 409 `backup_not_configured` answer (its text names no key, folder or secret). */
  private requireConfigured(): { key: Buffer; target: BackupTarget } {
    const key = this.readKey();
    if (this.env.BACKUP_ENABLED !== true || key === null || this.target === null) throw notConfigured();
    return { key, target: this.target };
  }

  private secrets(key: Buffer | null): string[] {
    return secretsOf({
      databaseUrl: this.env.DATABASE_URL,
      restoreTestDatabaseUrl: this.env.BACKUP_RESTORE_TEST_DATABASE_URL ?? null,
      backupKeyText: this.env.BACKUP_ENCRYPTION_KEY ?? null,
      backupKey: key,
      dataKeyText: this.env.DATA_ENCRYPTION_KEY ?? null,
    });
  }

  // ---------- starting a run ----------

  /**
   * Starts a run: the row, status running. Takes an advisory lock for the check and the insert, so two starts at the same moment (two
   * requests, two servers) cannot both pass: the second one finds the first one's running row and answers 409 `backup_running`. A run
   * that has been "running" for more than two hours was left by a stopped server: it is marked failed and no longer blocks.
   * A scheduled run is keyed by the Pakistan day: a second attempt the same day finds the first one and starts nothing (`created` false).
   * `after` runs in the same transaction (the audit row and the job of a manual run).
   */
  async begin(
    trigger: BackupRunTrigger,
    actor: Actor | null,
    after?: (tx: Prisma.TransactionClient, run: RunRow) => Promise<void>,
  ): Promise<{ run: RunRow; created: boolean }> {
    const { target } = this.requireConfigured();
    if (trigger === 'manual' && !actor) throw new BackupServiceError('actor_required', 'A manual backup needs the person who started it');
    const now = this.clock.now();
    const id = randomUUID();
    const dedupeKey = trigger === 'scheduled' ? nightlyJobKey(pkDate(now)) : manualJobKey(id);
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${LOCK_NAME}::text))`;
      if (trigger === 'scheduled') {
        const existing = await tx.backupRun.findUnique({ where: { dedupeKey } });
        if (existing) return { run: existing, created: false };
      }
      const running = await tx.backupRun.findMany({ where: { status: 'running' }, select: FACT_SELECT });
      for (const stale of running) {
        if (now.getTime() - stale.startedAt.getTime() >= RUN_STALE_AFTER_MS) {
          await tx.backupRun.update({
            where: { id: stale.id },
            data: { status: 'failed', finishedAt: now, error: 'The run did not finish: the server stopped, or it took more than two hours' },
          });
        }
      }
      if (isRunInProgress(running.map(toFact), now)) throw backupRunning();
      const run = await tx.backupRun.create({
        data: { id, trigger, isMonthly: false, status: 'running', target: target.name, startedAt: now, triggeredBy: actor?.id ?? null, dedupeKey },
      });
      if (after) await after(tx, run);
      return { run, created: true };
    }, TX_OPTIONS);
  }

  /** A whole run, waited for: `begin` then `execute`. Used by the nightly job and by tests. A failed backup is returned, not thrown. */
  async run(kind: BackupKind, trigger: BackupRunTrigger, actor: Actor | null = null): Promise<RunOutcome> {
    const { run, created } = await this.begin(trigger, actor);
    if (!created) return this.outcomeOfExisting(run, kind);
    return this.execute(run, kind, actor?.empId ?? null);
  }

  /**
   * `POST /backups/run`: the row, the audit row and the job `backup.manual:<uuid>` are written in one transaction, and the answer is
   * immediate. The job runner does the work (at once when background work is on, else at its next tick).
   */
  async startManual(actor: Actor, client: RequestInfo): Promise<{ runId: string }> {
    const { run } = await this.begin('manual', actor, async (tx, row) => {
      await this.audit.record(
        { actorId: actor.id, action: 'backup.run.requested', targetType: 'backup_run', targetId: runRef(row.id), details: { trigger: 'manual' }, ip: client.ip, userAgent: client.userAgent },
        tx,
      );
      await this.jobs.schedule(BACKUP_MANUAL_JOB, manualJobKey(row.id), this.clock.now(), { runId: row.id }, actor.id, tx);
    });
    if (this.env.OUTBOX_DISPATCH_INTERVAL_MS > 0) void this.jobs.tick().catch((error) => this.logger.warn(`The job runner could not start the manual backup now: ${(error as Error).message}`));
    return { runId: run.id };
  }

  /** The handler of the job `backup.manual`: runs the row that `startManual` created. A row that is not running any more is left alone. */
  async handleManualJob(payload: Record<string, unknown>): Promise<RunOutcome | null> {
    const runId = typeof payload.runId === 'string' ? payload.runId : '';
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId)) return null;
    if (this.inFlight.has(runId)) return null;
    const row = await this.prisma.backupRun.findUnique({ where: { id: runId } });
    if (!row || row.status !== 'running' || row.trigger !== 'manual') return null;
    const person = row.triggeredBy ? await this.prisma.employee.findUnique({ where: { id: row.triggeredBy }, select: { empId: true } }) : null;
    return this.execute(row, 'daily', person?.empId ?? null);
  }

  /**
   * The handler of the job `backup.nightly`: one scheduled run for today's Pakistan day. Does nothing when backups are not configured
   * or today's run already exists. Throws `backup_running` when another backup is going (the job runner tries again in a minute).
   * A backup that FAILS does not throw: the run row says so and the event raises the notice (a retry the same day would find the row).
   */
  async runScheduled(): Promise<RunOutcome | null> {
    if (!this.configuration().configured) {
      this.logger.log('The nightly backup was skipped: backups are not set up on this server');
      return null;
    }
    const { run, created } = await this.begin('scheduled', null);
    if (!created) return null;
    return this.execute(run, 'daily', null);
  }

  private async outcomeOfExisting(run: RunRow, kind: BackupKind): Promise<RunOutcome> {
    const copies = await this.copyFacts();
    return { runId: run.id, status: run.status === 'succeeded' ? 'succeeded' : 'failed', ok: run.status === 'succeeded', kind: run.isMonthly ? 'monthly' : kind, copiesKept: copies.filter(isCopy).length };
  }

  // ---------- doing the work ----------

  /**
   * Runs the work of a row that `begin` created. Never throws for a failed backup; throws only when the database itself fails.
   *
   * There are two halves with a hard line between them. Until the row says "succeeded" any problem goes to the failure path (`fail`).
   * Once the row says "succeeded" the copy is real: what comes after (retention, the event) is best effort and can never mark the run
   * failed or remove its files.
   */
  async execute(run: RunRow, requestedKind: BackupKind, actorEmpId: string | null): Promise<RunOutcome> {
    if (this.inFlight.has(run.id)) throw new BackupServiceError('already_running', 'This backup is already being made');
    this.inFlight.add(run.id);
    try {
      /** The objects this run has stored so far (what the failure path may remove). */
      const stored: string[] = [];
      let copy: SealedCopy;
      try {
        copy = await this.makeCopy(run, requestedKind, stored);
      } catch (error) {
        return await this.fail(run, requestedKind, actorEmpId, error, stored);
      }
      return await this.afterSuccess(run, actorEmpId, copy);
    } finally {
      this.inFlight.delete(run.id);
    }
  }

  /** Steps 1 to 4: the database copy, the files copy, the manifest, and the row moved to "succeeded". */
  private async makeCopy(run: RunRow, requestedKind: BackupKind, stored: string[]): Promise<SealedCopy> {
    const key = this.readKey();
    const target = this.target;
    if (this.env.BACKUP_ENABLED !== true || key === null || target === null) {
      throw new BackupServiceError('not_configured', 'Backups are switched off, or the backup key or the backup folder is not set up');
    }
    const startedAt = run.startedAt;
    const keyId = keyIdOf(key);
    const dbKey = backupObjectKey('db', run.id, startedAt);
    const filesKey = backupObjectKey('files', run.id, startedAt);
    const manifestKey = backupObjectKey('manifest', run.id, startedAt);

    const anchor = await this.anchorHead();
    const [schemaMigration, pgDumpVersion] = await Promise.all([this.newestMigration(), this.dump.version().catch(() => null)]);

    // 1. the database
    const dbStats = newCryptoStats();
    const dump = this.dump.start(this.env.DATABASE_URL);
    let dbPut: { bytes: number; sha256: string } | null = null;
    let putError: unknown = null;
    try {
      dbPut = await target.put(dbKey, encryptStream(dump.stream, key, { stats: dbStats }));
      stored.push(dbKey);
    } catch (error) {
      putError = error;
      // The target gave up: stop the dump (the runner then kills pg_dump) instead of leaving it waiting for a reader.
      dump.stream.destroy();
    }
    // Whatever the target said, pg_dump's own verdict comes first: its message says WHY the dump failed. When the dump was only
    // stopped because the target gave up ("aborted"), the target's error is the cause.
    const dumpError = await dump.done.then(
      () => null,
      (error: unknown) => error,
    );
    if (dumpError !== null && !(dumpError instanceof PgToolError && dumpError.code === 'aborted' && putError !== null)) throw dumpError;
    if (putError !== null || dbPut === null) throw putError ?? new BackupServiceError('db_not_stored', 'The database copy was not stored');

    // 2. the uploaded files
    let skippedNames = 0;
    const storageRoot = resolve(this.env.FILE_STORAGE_ROOT);
    const packed = packFiles(listStorageFiles(storageRoot, { exclude: this.excludedFolder(storageRoot), onSkipped: () => void (skippedNames += 1) }));
    const filesStats = newCryptoStats();
    const filesPut = await target.put(filesKey, encryptStream(packed.chunks, key, { stats: filesStats }));
    stored.push(filesKey);
    const archive = packed.manifest();

    // 3. the manifest (plain: it holds names, sizes and checksums, never a key)
    const siblings = await this.copyFacts();
    const isMonthly = requestedKind === 'monthly' || isMonthlyCopy(siblings.filter((fact) => fact.id !== run.id), startedAt);
    const manifest = buildManifest({
      runId: run.id,
      kind: isMonthly ? 'monthly' : 'daily',
      trigger: run.trigger === 'manual' ? 'manual' : 'scheduled',
      createdAt: startedAt,
      keyId,
      keyLabel: this.env.BACKUP_ENCRYPTION_KEY_ID,
      chunkBytes: DEFAULT_CHUNK_BYTES,
      database: { objectKey: dbKey, bytes: dbPut.bytes, plainBytes: dbStats.plainBytes, sha256: dbPut.sha256, pgDumpVersion, schemaMigration },
      files: { objectKey: filesKey, bytes: filesPut.bytes, plainBytes: filesStats.plainBytes, sha256: filesPut.sha256, count: archive.count, archiveSha256: archiveManifestSha256(archive) },
      audit: anchor,
    });
    await target.put(manifestKey, Readable.from([Buffer.from(serializeManifest(manifest), 'utf8')], { objectMode: false }));
    stored.push(manifestKey);

    // 4. the row (the database refuses this when the run is no longer "running", for example after it was given up as dead)
    await this.prisma.backupRun.update({
      where: { id: run.id },
      data: {
        status: 'succeeded',
        finishedAt: new Date(Math.max(this.clock.now().getTime(), startedAt.getTime())),
        isMonthly,
        dbRef: dbKey,
        filesRef: filesKey,
        manifestRef: manifestKey,
        dbBytes: BigInt(dbPut.bytes),
        filesBytes: BigInt(filesPut.bytes),
        dbSha256: dbPut.sha256,
        filesSha256: filesPut.sha256,
        filesCount: archive.count,
        keyId,
        pgDumpVersion,
        schemaMigration,
        auditHeadSeq: anchor.headSeq,
        auditHeadHash: anchor.headHash,
        error: skippedNames > 0 ? `Warning: ${skippedNames} file(s) with a name that cannot be archived safely were left out` : null,
      },
    });
    return { kind: isMonthly ? 'monthly' : 'daily', bytes: dbPut.bytes + filesPut.bytes, files: archive.count };
  }

  /** Steps 5 and 6, after the row says "succeeded": retention, then the event. Best effort: a problem here is logged and changes nothing about the copy. */
  private async afterSuccess(run: RunRow, actorEmpId: string | null, copy: SealedCopy): Promise<RunOutcome> {
    const secrets = this.secrets(this.readKey());
    // copiesKept is what exists after the pruning
    let copiesKept = 1;
    try {
      copiesKept = (await this.prune()).copiesKept;
    } catch (error) {
      this.logger.warn(`Retention could not run after backup ${runRef(run.id)}: ${describeFailure(error, secrets)}`);
      copiesKept = await this.countCopies().catch(() => copiesKept);
    }
    try {
      await this.outbox.emit({ type: 'backup.completed', actor: actorEmpId ?? 'system', payload: { kind: copy.kind, ok: true, copiesKept } });
    } catch (error) {
      this.logger.error(`Backup ${runRef(run.id)} succeeded, but its backup.completed event could not be written: ${describeFailure(error, secrets)}`);
    }
    this.logger.log(`Backup ${runRef(run.id)} succeeded (${copy.kind}, ${copy.bytes} bytes, ${copy.files} files)`);
    // never rejects; with background work on it does not wait for the transfer (the job runner must not be held by it)
    await this.offsiteCopies?.startAfterBackup(run.id);
    return { runId: run.id, status: 'succeeded', ok: true, kind: copy.kind, copiesKept };
  }

  private async countCopies(): Promise<number> {
    return (await this.copyFacts()).filter(isCopy).length;
  }

  /**
   * The failure path: remove what was stored, mark the row failed with a scrubbed text, and emit `backup.completed` (ok false) in the same
   * transaction. The ROW decides what may be removed: a run that is recorded as succeeded keeps its files whatever was reported, and when
   * the row cannot be read nothing is removed (this throws first). An unused object is harmless; a missing backup is not.
   */
  private async fail(run: RunRow, requestedKind: BackupKind, actorEmpId: string | null, error: unknown, stored: string[]): Promise<RunOutcome> {
    const secrets = this.secrets(this.readKey());
    const message = describeFailure(error, secrets);
    this.logger.warn(`Backup ${runRef(run.id)} failed: ${message}`);
    const current = await this.prisma.backupRun.findUnique({ where: { id: run.id }, select: { status: true, isMonthly: true } });
    if (current?.status === 'succeeded') {
      this.logger.error(`Backup ${runRef(run.id)} is recorded as succeeded although a step reported an error: its files are kept`);
      return { runId: run.id, status: 'succeeded', ok: true, kind: backupKind(current), copiesKept: await this.countCopies() };
    }
    if (this.target) {
      for (const objectKey of stored) {
        try {
          await this.target.delete(objectKey);
        } catch (cleanupError) {
          this.logger.warn(`Could not remove a part of failed backup ${runRef(run.id)}: ${describeFailure(cleanupError, secrets)}`);
        }
      }
    }
    const finishedAt = new Date(Math.max(this.clock.now().getTime(), run.startedAt.getTime()));
    const kind: BackupKind = requestedKind === 'monthly' || isMonthlyCopy((await this.copyFacts()).filter((fact) => fact.id !== run.id), run.startedAt) ? 'monthly' : 'daily';
    const copiesKept = await this.countCopies();
    await this.prisma.$transaction(async (tx) => {
      // only a run that is still "running" can be marked: one already given up as dead keeps the reason it has
      await tx.backupRun.updateMany({ where: { id: run.id, status: 'running' }, data: { status: 'failed', finishedAt, error: message } });
      await this.outbox.emit({ type: 'backup.completed', actor: actorEmpId ?? 'system', payload: { kind, ok: false, copiesKept } }, tx);
    });
    return { runId: run.id, status: 'failed', ok: false, kind, copiesKept };
  }

  /** The backup folder when it lies inside the uploaded files folder, so a backup never contains its own earlier backups. */
  private excludedFolder(storageRoot: string): string | null {
    const location = this.target?.describe().location;
    if (!location || this.target?.describe().offsite) return null;
    return isInsideFolder(storageRoot, location) ? location : null;
  }

  private async anchorHead(): Promise<Pick<AuditAnchor, 'headSeq' | 'headHash'>> {
    if (!this.anchor) return { headSeq: null, headHash: null };
    try {
      const head = await this.anchor.head();
      const consistent = head !== null && (head.headSeq === null) === (head.headHash === null);
      return consistent ? { headSeq: head.headSeq, headHash: head.headHash } : { headSeq: null, headHash: null };
    } catch (error) {
      // The anchor is an extra: a backup without it is still a backup (and the manifest says so with nulls).
      this.logger.warn(`The audit chain head could not be read for the backup: ${(error as Error).name}`);
      return { headSeq: null, headHash: null };
    }
  }

  /** The newest applied migration (by name, which starts with its timestamp), or null. */
  private async newestMigration(): Promise<string | null> {
    try {
      const rows = await this.prisma.$queryRaw<Array<{ name: string }>>`SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name DESC LIMIT 1`;
      const name = rows[0]?.name;
      return typeof name === 'string' && name.length > 0 && name.length <= 120 ? name : null;
    } catch {
      return null;
    }
  }

  // ---------- retention ----------

  /** The runs of the target in use, newest first (what retention and the monthly rule work on). */
  private async copyFacts(): Promise<BackupRunFact[]> {
    const rows = await this.prisma.backupRun.findMany({ where: this.target ? { target: this.target.name } : { id: '00000000-0000-0000-0000-000000000000' }, select: FACT_SELECT, orderBy: { startedAt: 'desc' }, take: RUN_WINDOW });
    return rows.map(toFact);
  }

  /**
   * Retention (design 4.2): keeps every copy of the last 30 Pakistan days, the 12 newest monthly copies and always the newest copy; removes
   * the rest. It removes ONLY objects whose key is exactly the one this program gave them (`backupObjectKey` of the run's own id and time),
   * one run at a time through the target; a run whose recorded names are anything else is left alone. Only runs of the target in use are
   * considered. A copy that cannot be removed keeps its row and is tried again the next night.
   */
  async prune(): Promise<PruneResult> {
    const target = this.target;
    const result: PruneResult = { pruned: 0, failed: 0, skipped: 0, copiesKept: 0 };
    if (!target) return result;
    const rows = await this.prisma.backupRun.findMany({ where: { target: target.name }, orderBy: { startedAt: 'desc' }, take: RUN_WINDOW });
    const plan = selectCopiesToKeep(rows.map(toFact), this.clock.now());
    const byId = new Map(rows.map((row) => [row.id, row]));
    const secrets = this.secrets(this.readKey());
    for (const id of plan.prune) {
      const row = byId.get(id);
      if (!row) continue;
      const objects = ownObjectsOf(row);
      if (objects === null) {
        result.skipped += 1;
        this.logger.warn(`Retention left backup ${runRef(row.id)} alone: its object names are not the ones this program gives`);
        continue;
      }
      try {
        for (const objectKey of objects) await target.delete(objectKey);
        await this.prisma.backupRun.update({ where: { id: row.id }, data: { prunedAt: new Date(Math.max(this.clock.now().getTime(), row.startedAt.getTime())) } });
        result.pruned += 1;
      } catch (error) {
        result.failed += 1;
        this.logger.warn(`Retention could not remove backup ${runRef(row.id)}: ${describeFailure(error, secrets)}`);
      }
    }
    result.copiesKept = plan.keep.length + result.failed + result.skipped;
    return result;
  }

  // ---------- status ----------

  /**
   * `GET /backups/status`: the answer of the Backups screen, checked against the contract before it is returned (so a field that is not
   * in the contract, a path, a checksum or a key id, can never ride along). `configured` and `offsite` are honest: `configured` is false
   * when backups are off, the key is missing or invalid, or the backup folder is not usable; `offsite` is true only when the NEWEST
   * successful backup is somewhere else too: its copy on the configured second server has been checked (or the target itself is
   * off-site). `offsiteError` is the fixed sentence of the newest failed attempt for that backup; the address and the folder of the
   * second server are never shown.
   */
  async status(): Promise<BackupStatusView> {
    const now = this.clock.now();
    const [rows, tests] = await Promise.all([
      this.prisma.backupRun.findMany({ orderBy: { startedAt: 'desc' }, take: RUN_WINDOW }),
      this.prisma.backupRestoreTest.findMany({ orderBy: { testedAt: 'desc' }, take: RECENT_TESTS }),
    ]);
    const facts = rows.map(toFact);
    const people = await this.prisma.employee.findMany({ where: { id: { in: tests.map((t) => t.testedBy).filter((id): id is string => id !== null) } }, select: { id: true, empId: true } });
    const empIdOf = new Map(people.map((p) => [p.id, p.empId]));
    const config = this.configuration();
    const health = backupHealth(facts, now);
    const finished = facts.filter((fact) => fact.status !== 'running');
    const newestFinished = finished.length > 0 ? finished.reduce((a, b) => (b.startedAt.getTime() > a.startedAt.getTime() ? b : a)) : null;
    const counts = copyCounts(facts, now);

    const recent: BackupRunRowView[] = rows.slice(0, RECENT_RUNS).map((row) => ({
      id: row.id,
      at: row.startedAt.toISOString(),
      kind: backupKind(row),
      trigger: row.trigger === 'manual' ? 'manual' : 'scheduled',
      status: row.status as BackupRunStatus,
      sizeMb: sizeMb(Number(row.dbBytes ?? 0n) + Number(row.filesBytes ?? 0n)),
      ok: row.status === 'succeeded',
      durationMin: row.finishedAt ? durationMinutes(row.startedAt, row.finishedAt) : 0,
    }));
    const restoreTests = tests.flatMap((test): BackupRestoreTestView[] => {
      const view = restoreTestView(test, empIdOf);
      return view ? [view] : [];
    });

    const target = this.target;
    const newestCopy = target ? rows.find((row) => row.target === target.name && isCopy(toFact(row))) : undefined;
    const second: OffsiteState = this.offsiteCopies ? await this.offsiteCopies.state(newestCopy?.id ?? null) : { configured: false, verifiedAt: null, error: null };
    // only while backups are on and set up: a switched-off server makes and checks no copy
    const copiedAt = config.configured ? second.verifiedAt : null;
    const offsite = config.offsite || copiedAt !== null;

    const view = {
      configured: config.configured,
      offsite,
      offsiteConfigured: second.configured,
      offsiteCopiedAt: copiedAt ? copiedAt.toISOString() : null,
      offsiteError: !offsite && config.configured && second.configured ? second.error : null,
      lastBackupAt: newestFinished ? newestFinished.startedAt.toISOString() : null,
      ok: health.ok,
      nextBackupAt: config.configured ? nextBackupAt(now).toISOString() : null,
      dailyCopies: counts.dailyCopies,
      monthlyCopies: counts.monthlyCopies,
      running: isRunInProgress(facts, now),
      location: this.target?.describe().location ?? 'No backup folder is set up',
      encrypted: true as const,
      dailyKept: counts.dailyKept as 30,
      monthlyKept: counts.monthlyKept as 12,
      recent,
      lastRestoreTest: restoreTests[0] ?? null,
      restoreTests,
    };
    return backupStatusViewSchema.parse(view);
  }
}

/**
 * One restore test as the screens see it: `by` is the Emp-ID of the person (a manual record) or "system" (the automatic check), and the
 * automatic check's `checks` are read back with the contract schema (anything else is shown as no checks). A manual record whose person
 * cannot be found gives null (it cannot be shown without a name; employees are never deleted, so this does not happen).
 */
export function restoreTestView(
  test: { testedAt: Date; ok: boolean; testedBy: string | null; durationMin: number; note: string; kind: string; checks: Prisma.JsonValue },
  empIdOf: ReadonlyMap<string, string>,
): BackupRestoreTestView | null {
  const manual = test.kind === 'manual';
  const by = manual ? empIdOf.get(test.testedBy ?? '') : 'system';
  if (!by) return null;
  const parsed = manual ? null : backupRestoreChecksSchema.safeParse(test.checks);
  return { at: test.testedAt.toISOString(), ok: test.ok, by, durationMin: test.durationMin, note: test.note, kind: manual ? 'manual' : 'automatic', checks: parsed?.success ? parsed.data : null };
}
