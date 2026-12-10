import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { BackupRestoreTestRequest, BackupRestoreTestView } from '@aceva/contracts';
import { AuditService } from '../access/audit.service';
import type { Actor } from '../access/access.types';
import type { RequestInfo } from '../access/decorators';
import { Clock } from '../common/clock';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { OutboxService } from '../events/outbox.service';
import { Prisma, type BackupRun } from '../generated/prisma/client';
import { JobRunner } from '../jobs/job-runner.service';
import { PrismaService } from '../prisma/prisma.service';
import { parseBackupKey } from './backup-crypto';
import { BACKUP_TARGET_TOKEN, RESTORE_LISTER, type RestoreLister } from './backup.tokens';
import type { BackupTarget } from './backup-target';
import { toFact, restoreTestView } from './backup.service';
import { checkCopy, checksForRow } from './restore-check';
import { BACKUP_RESTORE_TEST_JOB, runRef } from './rules/backup-config';
import { describeFailure, secretsOf } from './rules/backup-errors';
import type { RunRecord } from './rules/backup-manifest';
import { durationMinutes, isCopy } from './rules/backup-rules';
import type { RestoreChecks, RestoreFailureCode } from './rules/restore-verification';

const RESTORE_TEST_MAX_MINUTES = 600;
const COPY_WINDOW = 60;

/** What one automatic check came to (the row it wrote is the record; this is for the caller and the tests). */
export interface RestoreTestOutcome {
  ok: boolean;
  /** The run that was checked (a UUID, internal). */
  runId: string;
  failures: RestoreFailureCode[];
  /** The core tables the dump does NOT list (empty on a good copy). */
  missingTables: string[];
  checks: RestoreChecks;
  note: string;
}

const notConfigured = (): ConflictException =>
  new ConflictException({ statusCode: 409, code: 'backup_not_configured', message: 'Backups are switched off, or the backup key or the backup folder is not set up' });
const notRestorable = (message: string): ConflictException => new ConflictException({ statusCode: 409, code: 'run_not_restorable', message });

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

/**
 * Module 12, part B: the restore tests.
 *
 *  - `verify`: the AUTOMATIC monthly check (level 1 of design 5.2, done by `checkCopy`). Takes the newest copy and proves it can still be read:
 *      the encrypted objects have the checksums the run recorded; the database copy decrypts completely (every chunk's tag), has the size
 *      the manifest says, and `pg_restore --list` reads its table of contents and finds the core tables; the files archive decrypts and
 *      every file's SHA-256 and the archive's own manifest match; the manifest agrees with the run row. NO restore into a database, and
 *      the decrypted dump is never written to disk (it is piped to pg_restore). Writes a `backup_restore_tests` row (kind automatic)
 *      and emits `backup.restore_tested`.
 *  - `recordManual`: the Director or the CTO (`backup.manage`) records that a REAL restore was tried on a test server. Audited.
 */
@Injectable()
export class RestoreTesterService {
  private readonly logger = new Logger('BackupRestoreTest');
  private checking = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
    private readonly jobs: JobRunner,
    private readonly clock: Clock,
    @Inject(ENV) private readonly env: Env,
    @Inject(BACKUP_TARGET_TOKEN) private readonly target: BackupTarget | null,
    @Inject(RESTORE_LISTER) private readonly lister: RestoreLister,
  ) {}

  private readKey(): Buffer | null {
    const text = this.env.BACKUP_ENCRYPTION_KEY;
    if (!text) return null;
    try {
      return parseBackupKey(text);
    } catch {
      return null;
    }
  }

  private requireConfigured(): { key: Buffer; target: BackupTarget } {
    const key = this.readKey();
    if (this.env.BACKUP_ENABLED !== true || key === null || this.target === null) throw notConfigured();
    return { key, target: this.target };
  }

  // ---------- the automatic check ----------

  /**
   * Checks the newest copy (or the run named) and records the result. Returns null (and records nothing) when backups are not set up, when
   * there is no copy yet, or when a check is already going on in this process. A copy that FAILS the check is recorded (ok false), not thrown.
   */
  async verify(options: { runId?: string } = {}): Promise<RestoreTestOutcome | null> {
    const key = this.readKey();
    const target = this.target;
    if (this.env.BACKUP_ENABLED !== true || key === null || target === null) {
      this.logger.log('The restore check was skipped: backups are not set up on this server');
      return null;
    }
    if (this.checking) return null;
    this.checking = true;
    try {
      const run = await this.pickRun(target, options.runId);
      if (!run) {
        this.logger.log('The restore check was skipped: there is no backup copy yet');
        return null;
      }
      const secrets = secretsOf({ databaseUrl: this.env.DATABASE_URL, backupKeyText: this.env.BACKUP_ENCRYPTION_KEY ?? null, backupKey: key, dataKeyText: this.env.DATA_ENCRYPTION_KEY ?? null });
      const startedAt = this.clock.now();
      const result = await checkCopy({
        target,
        key,
        run: recordOf(run),
        manifestRef: run.manifestRef,
        lister: this.lister,
        onListError: (error) => this.logger.warn(`pg_restore could not list the dump: ${describeFailure(error, secrets)}`),
      });
      const finishedAt = this.clock.now();
      const durationMin = Math.min(RESTORE_TEST_MAX_MINUTES, durationMinutes(startedAt, finishedAt));
      await this.prisma.$transaction(async (tx) => {
        await tx.backupRestoreTest.create({
          data: { runId: run.id, kind: 'automatic', testedAt: finishedAt, testedBy: null, ok: result.ok, durationMin, note: result.note, checks: checksForRow(result) as unknown as Prisma.InputJsonValue },
        });
        await this.outbox.emit({ type: 'backup.restore_tested', actor: 'system', payload: { ok: result.ok, byEmpId: null } }, tx);
      });
      this.logger.log(`Restore check of backup ${runRef(run.id)}: ${result.ok ? 'passed' : `FAILED (${[...result.failures, ...result.missingTables.map(() => 'missing_table')].join(', ')})`}`);
      return { ok: result.ok, runId: run.id, failures: result.failures, missingTables: result.missingTables, checks: result.checks, note: result.note };
    } finally {
      this.checking = false;
    }
  }

  /** True when there is a copy that a check could look at (backups set up and at least one successful, unpruned run in the target). */
  async hasCopy(): Promise<boolean> {
    if (this.readKey() === null || this.target === null) return false;
    return (await this.pickRun(this.target, undefined)) !== null;
  }

  private async pickRun(target: BackupTarget, runId: string | undefined): Promise<BackupRun | null> {
    if (runId) {
      const row = await this.prisma.backupRun.findUnique({ where: { id: runId } });
      return row && isCopy(toFact(row)) ? row : null;
    }
    const rows = await this.prisma.backupRun.findMany({ where: { target: target.name, status: 'succeeded', prunedAt: null }, orderBy: { startedAt: 'desc' }, take: COPY_WINDOW });
    return rows.find((row) => isCopy(toFact(row))) ?? null;
  }

  // ---------- starting a check by request ----------

  /** `POST /backups/restore-tests/verify`: schedules the automatic check as a job and answers at once with the job's name. */
  async requestVerify(actor: Actor, client: RequestInfo): Promise<{ jobId: string }> {
    this.requireConfigured();
    const token = randomUUID();
    const jobId = `${BACKUP_RESTORE_TEST_JOB}.manual:${token}`;
    await this.prisma.$transaction(async (tx) => {
      await this.audit.record(
        { actorId: actor.id, action: 'backup.restore_test.requested', targetType: 'backup_restore_test', targetId: runRef(token), details: { kind: 'automatic' }, ip: client.ip, userAgent: client.userAgent },
        tx,
      );
      await this.jobs.schedule(BACKUP_RESTORE_TEST_JOB, jobId, this.clock.now(), {}, actor.id, tx);
    });
    if (this.env.OUTBOX_DISPATCH_INTERVAL_MS > 0) void this.jobs.tick().catch((error) => this.logger.warn(`The job runner could not start the restore check now: ${(error as Error).message}`));
    return { jobId };
  }

  /** The handler of the job `backup.restore_test` (the monthly one and the one a person asked for). */
  async handleJob(): Promise<RestoreTestOutcome | null> {
    return this.verify();
  }

  // ---------- the manual record ----------

  /**
   * `POST /backups/restore-tests`: a person (Director or CTO) records that a real restore was tried on a test server. The copy is the one
   * named, or the newest good one. 404 for a run that does not exist, 409 `run_not_restorable` for a run that failed, is still running or
   * was pruned (or when there is no copy at all). The row, the audit row and the event are one transaction.
   */
  async recordManual(actor: Actor, input: Pick<BackupRestoreTestRequest, 'runId' | 'ok' | 'durationMin' | 'note'>, client: RequestInfo): Promise<BackupRestoreTestView> {
    let run: BackupRun | null;
    if (input.runId) {
      run = await this.prisma.backupRun.findUnique({ where: { id: input.runId } });
      if (!run) throw new NotFoundException({ statusCode: 404, code: 'not_found', message: 'That backup does not exist' });
      if (!isCopy(toFact(run))) throw notRestorable('That backup did not succeed or was already removed, so it cannot be restored');
    } else {
      const rows = await this.prisma.backupRun.findMany({ where: { status: 'succeeded', prunedAt: null }, orderBy: { startedAt: 'desc' }, take: COPY_WINDOW });
      run = rows.find((row) => isCopy(toFact(row))) ?? null;
      if (!run) throw notRestorable('There is no backup copy to record a restore test for yet');
    }
    const testedAt = this.clock.now();
    const chosen = run;
    const created = await this.prisma.$transaction(async (tx) => {
      const row = await tx.backupRestoreTest.create({
        data: { runId: chosen.id, kind: 'manual', testedAt, testedBy: actor.id, ok: input.ok, durationMin: input.durationMin, note: input.note },
      });
      await this.audit.record(
        {
          actorId: actor.id,
          action: 'backup.restore_test.recorded',
          targetType: 'backup_run',
          targetId: runRef(chosen.id),
          reason: input.note,
          details: { ok: input.ok, durationMin: input.durationMin, kind: 'manual' },
          ip: client.ip,
          userAgent: client.userAgent,
        },
        tx,
      );
      await this.outbox.emit({ type: 'backup.restore_tested', actor: actor.empId, payload: { ok: input.ok, byEmpId: actor.empId } }, tx);
      return row;
    });
    const view = restoreTestView(created, new Map([[actor.id, actor.empId]]));
    if (!view) throw new Error('A restore test was recorded but could not be shown');
    return view;
  }
}
