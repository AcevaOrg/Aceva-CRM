import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { AuditService } from '../access/audit.service';
import { Clock } from '../common/clock';
import { isUniqueViolation } from '../common/db-rules';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import type { BackupRun } from '../generated/prisma/client';
import { NotificationService } from '../notifications/notification.service';
import { bodyText, dayText, titleText } from '../notifications/rules/notification-text';
import { PrismaService } from '../prisma/prisma.service';
import { BACKUP_MAGIC } from './backup-crypto';
import type { BackupTarget } from './backup-target';
import { BACKUP_TARGET_TOKEN, OFFSITE_RUNNER, OFFSITE_TIMEOUTS } from './backup.tokens';
import { splitObjectKey } from './offsite/offsite-commands';
import { destinationId, readOffsiteConfig, type OffsiteConfig } from './offsite/offsite-config';
import { CONNECTION_PROBLEMS, OffsiteError, UNREACHABLE_PROBLEMS, type OffsiteProblemCode } from './offsite/offsite-errors';
import { resolveOffsiteProgram, type RemoteRunner } from './offsite/offsite-runner';
import { OffsiteRemote, copyBackupObjects, inspectLocalFile, removeBackupObjects, type CopyObject, type OffsiteTimeouts } from './offsite/offsite-transfer';
import { runRef } from './rules/backup-config';
import { compareManifestToRun, parseManifest, type RunRecord } from './rules/backup-manifest';
import { isCopy, type BackupRunStatus } from './rules/backup-rules';
import { ownObjectsOf } from './rules/own-objects';

/** The retry looks at the successful copies of the last this many days (and always at the newest one). */
export const OFFSITE_RETRY_DAYS = 7;
const MAX_COPIES_PER_RETRY = 14;
const MAX_REMOVALS_PER_PASS = 50;
const RETRY_WORDS = 'The copy on this server is safe; the server tries again every hour.';

export type OffsiteCopyOutcome =
  | { status: 'verified' }
  | { status: 'failed'; problem: OffsiteProblemCode }
  | { status: 'skipped'; why: 'not_active' | 'busy' | 'not_a_copy' | 'foreign_names' | 'already_copied' };

export interface OffsiteRemovalResult {
  removed: number;
  failed: number;
  /** True when the pass stopped because the second server cannot be reached. */
  unreachable: boolean;
}

export interface OffsiteRetryResult {
  copied: number;
  failed: number;
  removed: number;
  removeFailed: number;
}

/** What the Backups screen shows about the off-site copy of one run. */
export interface OffsiteState {
  /** The off-site settings are all there. */
  configured: boolean;
  /** When a copy of the run at the configured place was verified; null when there is none. */
  verifiedAt: Date | null;
  /** Why the newest attempt failed (a fixed, secret-free sentence), when there is no verified copy. */
  error: string | null;
}

type Action = 'copy' | 'remove';

/** A target whose objects are files on this computer (the local folder). */
type FileTarget = BackupTarget & { filePathOf(key: string): Promise<string> };

const hasFiles = (target: BackupTarget): target is FileTarget => typeof (target as Partial<FileTarget>).filePathOf === 'function';

function recordOf(run: BackupRun): RunRecord {
  return {
    dbRef: run.dbRef,
    dbSha256: run.dbSha256,
    dbBytes: run.dbBytes === null ? null : Number(run.dbBytes),
    filesRef: run.filesRef,
    filesSha256: run.filesSha256,
    filesBytes: run.filesBytes === null ? null : Number(run.filesBytes),
    filesCount: run.filesCount,
    keyId: run.keyId,
    auditHeadSeq: run.auditHeadSeq,
    auditHeadHash: run.auditHeadHash,
  };
}

const isCopyRow = (run: BackupRun): boolean => isCopy({ ...run, status: run.status as BackupRunStatus });

/**
 * Module 12: the OFF-SITE copy of the backups, a second copy on the owner's own server, sent over SSH with the system's OpenSSH programs.
 *
 *  - After a local backup succeeded, its three objects (the encrypted database copy, the encrypted files copy and the plain manifest,
 *    which holds no secret) are sent and checked (`offsite/offsite-transfer.ts`). Before anything is sent, the local database and files
 *    copies must still have the checksum the run recorded and start like an encrypted backup file, and the manifest must pass its strict
 *    reader and agree with the run. So nothing unencrypted or damaged is ever sent.
 *  - Every attempt is a row of `backup_offsite_copies` (insert-only). A failure NEVER touches the local backup: it is recorded, shown on
 *    the Backups screen, audited, and the CTO and the Director get one notice (bell and email) per run.
 *  - When retention removed a local copy, exactly that run's objects (the names this program gave them, from its own record) are removed
 *    from the second server too. A removal that fails is tried again. The database alone is not enough: every one of the run's local
 *    files must really be gone, so someone who can only write to the database cannot make the server delete the off-site copies.
 *  - The job `backup.offsite_retry` (every hour, `BackupJobs`) sends recent copies that have no verified copy and finishes removals.
 *  - While background work is on, a transfer runs beside the job runner, one at a time (`inTurn`), so it never holds the other jobs.
 *  - Errors are fixed sentences (`offsite/offsite-errors.ts`): nothing ssh prints is stored, shown, audited or logged.
 */
@Injectable()
export class BackupOffsiteService {
  private readonly logger = new Logger('BackupOffsite');
  private readonly config: OffsiteConfig | null;
  /** Runs this process is sending or removing right now. */
  private readonly busy = new Set<string>();
  /** The off-site work of this process, one piece at a time, in the order asked for. */
  private queue: Promise<void> = Promise.resolve();
  private retryQueued = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
    @Inject(BACKUP_TARGET_TOKEN) private readonly target: BackupTarget | null,
    private readonly notifications: NotificationService,
    @Inject(OFFSITE_RUNNER) private readonly runner: RemoteRunner,
    @Inject(OFFSITE_TIMEOUTS) private readonly timeouts: OffsiteTimeouts,
  ) {
    this.config = readOffsiteConfig(env);
  }

  /** True when the off-site settings are all there. */
  isConfigured(): boolean {
    return this.config !== null;
  }

  /** True when copies can be sent now: set up, backups switched on, and the backups are files in a folder on this server. */
  private active(): boolean {
    return this.config !== null && this.env.BACKUP_ENABLED === true && this.target !== null && !this.target.describe().offsite;
  }

  /** Where copies count as sent to: the configured place AND the host key pinned for it, read fresh (a re-pin needs no restart). */
  private destination(): string {
    let knownHosts: string;
    try {
      knownHosts = readFileSync(this.config!.knownHostsFile, 'utf8');
    } catch {
      knownHosts = 'unreadable'; // nothing counts as sent there; the next attempt fails and says why
    }
    return destinationId(this.config!, knownHosts);
  }

  private remote(): OffsiteRemote {
    const config = this.config!;
    const ssh = resolveOffsiteProgram('ssh', config.sshBin);
    const scp = resolveOffsiteProgram('scp', config.scpBin);
    if (!ssh || !scp) throw new OffsiteError('program_missing');
    return new OffsiteRemote({ config, runner: this.runner, programs: { ssh, scp }, timeouts: this.timeouts });
  }

  // ---------- starting the work ----------

  /**
   * Puts a piece of off-site work behind what is already waiting. While background work is on (OUTBOX_DISPATCH_INTERVAL_MS above 0),
   * the caller does NOT wait: a transfer can take hours, and the one job runner, which runs one job at a time and also links the audit
   * log every minute, must never be held by it. With background work off (the tests), the caller waits. Never rejects.
   */
  private async inTurn(what: string, work: () => Promise<unknown>): Promise<void> {
    const next = this.queue.then(work).then(
      () => undefined,
      // only the database can make this fail (a remote problem is recorded, never thrown): the hourly retry comes back to it
      (error: unknown) => this.logger.warn(`The off-site ${what} could not run (${(error as Error)?.name ?? 'error'})`),
    );
    this.queue = next;
    if (this.env.OUTBOX_DISPATCH_INTERVAL_MS > 0) return;
    await next;
  }

  /** After a backup succeeded: `afterBackup`, in turn. */
  startAfterBackup(runId: string): Promise<void> {
    if (!this.active()) return Promise.resolve();
    return this.inTurn('step after a backup', () => this.afterBackup(runId));
  }

  /** The job `backup.offsite_retry`: `retry`, in turn. While one retry waits or runs, another one adds nothing. */
  startRetry(): Promise<void> {
    if (!this.active() || this.retryQueued) return Promise.resolve();
    this.retryQueued = true;
    return this.inTurn('retry', async () => {
      try {
        await this.retry();
      } finally {
        this.retryQueued = false;
      }
    });
  }

  /** Settles when the off-site work asked for so far is done (the tests wait for background work with it). */
  idle(): Promise<void> {
    return this.queue;
  }

  // ---------- after a backup ----------

  /** Sends the copy of a run that just succeeded, then removes what retention removed here. A remote problem never throws. */
  async afterBackup(runId: string): Promise<void> {
    if (!this.active()) return;
    const outcome = await this.copyRun(runId);
    if (outcome.status === 'failed' && UNREACHABLE_PROBLEMS.has(outcome.problem)) return; // the removals would fail the same way
    await this.removePruned(); // also after a timeout: old copies must keep going away
  }

  /** Sends one run's objects and records the result. Only a database failure throws. */
  async copyRun(runId: string): Promise<OffsiteCopyOutcome> {
    if (!this.active()) return { status: 'skipped', why: 'not_active' };
    if (this.busy.has(runId)) return { status: 'skipped', why: 'busy' };
    this.busy.add(runId);
    try {
      const run = await this.prisma.backupRun.findUnique({ where: { id: runId } });
      if (!run || run.target !== this.target!.name || !isCopyRow(run)) return { status: 'skipped', why: 'not_a_copy' };
      const destination = this.destination();
      if (await this.verifiedCopy(run.id, destination)) return { status: 'skipped', why: 'already_copied' };
      const keys = ownObjectsOf(run);
      if (keys === null || !run.dbRef || !run.manifestRef) {
        this.logger.warn(`Backup ${runRef(run.id)} was not sent off-site: its object names are not the ones this program gives`);
        return { status: 'skipped', why: 'foreign_names' };
      }
      let sent: { objects: number; bytes: number };
      try {
        const objects = await this.localObjects(run, keys);
        sent = await copyBackupObjects(this.remote(), objects);
      } catch (error) {
        const problem = this.problemOf(error, run.id);
        await this.recordFailure(run, destination, 'copy', problem);
        return { status: 'failed', problem: problem.code };
      }
      await this.recordVerified(run, destination, 'copy', sent.objects);
      this.logger.log(`Backup ${runRef(run.id)} is copied off-site and verified (${sent.objects} files, ${sent.bytes} bytes)`);
      return { status: 'verified' };
    } finally {
      this.busy.delete(runId);
    }
  }

  /** The local files of a run, each checked: the recorded checksum, an encrypted file, a manifest that agrees with the run. */
  private async localObjects(run: BackupRun, keys: readonly string[]): Promise<CopyObject[]> {
    const target = this.target!;
    if (!hasFiles(target)) throw new OffsiteError('local_missing');
    const objects: CopyObject[] = [];
    for (const key of keys) {
      const { folder } = splitObjectKey(key);
      let file: string;
      let seen: Awaited<ReturnType<typeof inspectLocalFile>>;
      let manifest: Buffer | null = null;
      try {
        file = await target.filePathOf(key);
        if (folder === 'manifest') {
          // read once: the bytes that are checked here are the bytes whose SHA-256 the second server must show
          manifest = await readFile(file);
          seen = { bytes: manifest.length, sha256: createHash('sha256').update(manifest).digest('hex'), head: manifest.subarray(0, 16) };
        } else {
          seen = await inspectLocalFile(file);
        }
      } catch {
        throw new OffsiteError('local_missing');
      }
      if (manifest !== null) {
        this.assertManifest(manifest.toString('utf8'), run);
      } else {
        if (seen.sha256 !== (folder === 'db' ? run.dbSha256 : run.filesSha256)) throw new OffsiteError('local_damaged');
        if (!seen.head.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) throw new OffsiteError('not_encrypted');
      }
      objects.push({ key, file, bytes: seen.bytes, sha256: seen.sha256 });
    }
    return objects;
  }

  /** The manifest is the only file that is not encrypted: it must pass the strict reader (no other field can ride along) and match. */
  private assertManifest(text: string, run: BackupRun): void {
    let different: string[];
    try {
      different = compareManifestToRun(parseManifest(text), recordOf(run));
    } catch {
      throw new OffsiteError('manifest_invalid');
    }
    if (different.length > 0) throw new OffsiteError('manifest_invalid');
  }

  private problemOf(error: unknown, runId: string): OffsiteError {
    if (error instanceof OffsiteError) return error;
    const code = (error as { code?: unknown })?.code;
    const name = typeof code === 'string' && /^[A-Za-z0-9_]{2,40}$/.test(code) ? code : ((error as Error)?.name ?? 'error');
    this.logger.error(`Off-site work on backup ${runRef(runId)} hit an unexpected error (${name})`);
    return new OffsiteError('unexpected');
  }

  // ---------- removal ----------

  /** Runs whose local copy retention removed, with something sent to the configured place and not yet removed from it. */
  private pendingRemovals(destination: string, take?: number): Promise<BackupRun[]> {
    return this.prisma.backupRun.findMany({
      where: {
        target: this.target!.name,
        prunedAt: { not: null },
        AND: [{ offsiteCopies: { some: { destination, action: 'copy' } } }, { offsiteCopies: { none: { destination, action: 'remove', verified: true } } }],
      },
      orderBy: { prunedAt: 'asc' },
      take,
    });
  }

  /**
   * True only when every local file of these keys is really gone. A file that is there, or that cannot be looked at, counts as "not gone":
   * `pruned_at` is one column that anyone who can write to the database can set, and the off-site copy must not be deleted on its word.
   */
  private async localCopyGone(keys: readonly string[]): Promise<boolean> {
    for (const key of keys) {
      try {
        if ((await this.target!.head(key)) !== null) return false;
      } catch {
        return false;
      }
    }
    return true;
  }

  /** Removes from the second server the objects of runs that retention removed here. Only database failures throw. */
  async removePruned(limit = MAX_REMOVALS_PER_PASS): Promise<OffsiteRemovalResult> {
    const result: OffsiteRemovalResult = { removed: 0, failed: 0, unreachable: false };
    if (!this.active()) return result;
    const destination = this.destination();
    let tried = 0;
    // all of them, not the first `limit`: runs that are left alone below must not stand in the way of the ones after them
    for (const run of await this.pendingRemovals(destination)) {
      if (tried >= limit) break;
      const keys = ownObjectsOf(run);
      if (keys === null || keys.length === 0 || this.busy.has(run.id)) continue;
      if (!(await this.localCopyGone(keys))) {
        // nothing is recorded: if the local files really go later, the removal happens then
        this.logger.warn(`Backup ${runRef(run.id)} is marked as removed here, but a local file of it is still there (or cannot be looked at): its off-site copy is kept`);
        continue;
      }
      tried += 1;
      this.busy.add(run.id);
      try {
        try {
          // a copy that never got verified may have left temporary files behind: they go with it
          await removeBackupObjects(this.remote(), keys, { partials: (await this.verifiedCopy(run.id, destination)) === null });
        } catch (error) {
          const problem = this.problemOf(error, run.id);
          await this.recordFailure(run, destination, 'remove', problem);
          result.failed += 1;
          if (problem.connectionProblem) {
            result.unreachable = true;
            break;
          }
          continue;
        }
        await this.recordVerified(run, destination, 'remove', keys.length);
        result.removed += 1;
      } finally {
        this.busy.delete(run.id);
      }
    }
    return result;
  }

  // ---------- the hourly retry ----------

  /** Recent copies (and the newest one) with no verified copy at the configured place, newest first. */
  private async pendingCopies(destination: string): Promise<BackupRun[]> {
    const where = { target: this.target!.name, status: 'succeeded', prunedAt: null };
    const newest = await this.prisma.backupRun.findFirst({ where, orderBy: { startedAt: 'desc' }, select: { id: true } });
    if (!newest) return [];
    const since = new Date(this.clock.now().getTime() - OFFSITE_RETRY_DAYS * 86_400_000);
    return this.prisma.backupRun.findMany({
      where: { ...where, OR: [{ startedAt: { gte: since } }, { id: newest.id }], offsiteCopies: { none: { destination, action: 'copy', verified: true } } },
      orderBy: { startedAt: 'desc' },
      take: MAX_COPIES_PER_RETRY,
    });
  }

  /** True when the retry job has something to do. */
  async hasPendingWork(): Promise<boolean> {
    if (!this.active()) return false;
    const destination = this.destination();
    return (await this.pendingCopies(destination)).length > 0 || (await this.pendingRemovals(destination, 1)).length > 0;
  }

  /**
   * The job `backup.offsite_retry`. Stops at once when the second server cannot be reached (the next hour tries again). After a timeout no
   * further copy is tried in this pass, but the removals still run.
   */
  async retry(): Promise<OffsiteRetryResult | null> {
    if (!this.active()) return null;
    const result: OffsiteRetryResult = { copied: 0, failed: 0, removed: 0, removeFailed: 0 };
    for (const run of await this.pendingCopies(this.destination())) {
      const outcome = await this.copyRun(run.id);
      if (outcome.status === 'verified') result.copied += 1;
      if (outcome.status === 'failed') {
        result.failed += 1;
        if (UNREACHABLE_PROBLEMS.has(outcome.problem)) return result;
        if (CONNECTION_PROBLEMS.has(outcome.problem)) break;
      }
    }
    const removal = await this.removePruned();
    result.removed = removal.removed;
    result.removeFailed = removal.failed;
    return result;
  }

  // ---------- what the screen shows ----------

  /** The off-site state of one run (the newest successful one), at the configured place. */
  async state(runId: string | null): Promise<OffsiteState> {
    if (this.config === null) return { configured: false, verifiedAt: null, error: null };
    if (runId === null) return { configured: true, verifiedAt: null, error: null };
    const destination = this.destination();
    const verified = await this.verifiedCopy(runId, destination);
    if (verified) return { configured: true, verifiedAt: verified.copiedAt, error: null };
    const last = await this.lastAttempt(runId, destination, 'copy');
    return { configured: true, verifiedAt: null, error: last?.error ?? null };
  }

  // ---------- records, audit and notice ----------

  private verifiedCopy(runId: string, destination: string) {
    return this.prisma.backupOffsiteCopy.findFirst({ where: { runId, destination, action: 'copy', verified: true }, select: { copiedAt: true } });
  }

  private lastAttempt(runId: string, destination: string, action: Action) {
    return this.prisma.backupOffsiteCopy.findFirst({ where: { runId, destination, action }, orderBy: [{ copiedAt: 'desc' }, { id: 'desc' }], select: { verified: true, error: true } });
  }

  private async recordVerified(run: BackupRun, destination: string, action: Action, objects: number): Promise<void> {
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.backupOffsiteCopy.create({ data: { runId: run.id, action, verified: true, destination, copiedAt: this.clock.now() } });
        const entry = { actorId: null, targetType: 'backup_run', targetId: runRef(run.id), details: { files: objects } };
        if (action === 'copy') await this.audit.record({ ...entry, action: 'backup.offsite.copied' }, tx);
        else await this.audit.record({ ...entry, action: 'backup.offsite.removed' }, tx);
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error; // another server recorded the same verified result first
    }
  }

  /**
   * A failed attempt: the record, an audit row (the first time, and again only when the reason changes, so an hourly retry against a
   * server that is down does not fill the audit log), and for a copy one notice per run to the CTO and the Director.
   */
  private async recordFailure(run: BackupRun, destination: string, action: Action, problem: OffsiteError): Promise<void> {
    const before = await this.lastAttempt(run.id, destination, action);
    this.logger.warn(`Off-site ${action === 'copy' ? 'copy' : 'removal'} of backup ${runRef(run.id)} failed: ${problem.message}`);
    await this.prisma.$transaction(async (tx) => {
      await tx.backupOffsiteCopy.create({ data: { runId: run.id, action, verified: false, destination, copiedAt: this.clock.now(), error: problem.message } });
      if (before && !before.verified && before.error === problem.message) return;
      const entry = { actorId: null, targetType: 'backup_run', targetId: runRef(run.id), details: { problem: problem.code, text: problem.message } };
      if (action === 'copy') await this.audit.record({ ...entry, action: 'backup.offsite.failed' }, tx);
      else await this.audit.record({ ...entry, action: 'backup.offsite.remove_failed' }, tx);
    });
    if (action === 'copy') await this.notify(run, problem);
  }

  /**
   * One notice per run (the dedupe key is the run) to the CTO and the Director, through the notification core: it is a security alert,
   * so its email is queued whatever the person chose, and the core's delivery worker sends it. Each person is told in a transaction of
   * their own. A problem here is logged and changes nothing.
   */
  private async notify(run: BackupRun, problem: OffsiteError): Promise<void> {
    try {
      const people = await this.prisma.employee.findMany({ where: { role: { key: { in: ['cto', 'director'] } }, status: { not: 'left' } }, select: { id: true, empId: true }, orderBy: { empId: 'asc' } });
      const body = bodyText(`The backup of ${dayText(run.startedAt)} (${runRef(run.id)}) could not be copied to the second server. ${problem.message}. ${RETRY_WORDS}`);
      for (const person of people) {
        await this.prisma
          .$transaction((tx) =>
            this.notifications.create(tx, {
              recipientId: person.id,
              type: 'security_alert',
              title: titleText('The off-site backup copy failed'),
              body,
              link: '/settings?section=backups',
              dedupeKey: `backup.offsite_failed:${runRef(run.id)}`,
            }),
          )
          .catch((error: unknown) => this.logger.warn(`The off-site notice for ${person.empId} could not be completed: ${(error as Error).name}`));
      }
    } catch (error) {
      this.logger.warn(`The off-site notice could not be written: ${(error as Error).name}`);
    }
  }
}
