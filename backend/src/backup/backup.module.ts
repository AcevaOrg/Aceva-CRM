import { Logger, Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { BackupAuditAnchors } from './backup-audit-anchors';
import { BackupOffsiteService } from './backup-offsite.service';
import { BackupController } from './backup.controller';
import { BackupJobs } from './backup-jobs.service';
import { BackupService } from './backup.service';
import { BACKUP_TARGET_TOKEN, DUMP_SOURCE, OFFSITE_RUNNER, OFFSITE_TIMEOUTS, RESTORE_LISTER } from './backup.tokens';
import type { BackupTarget } from './backup-target';
import { LocalBackupTarget } from './local-backup-target';
import { createProcessRunner } from './offsite/offsite-runner';
import { DEFAULT_OFFSITE_TIMEOUTS } from './offsite/offsite-transfer';
import { PgToolsRunner } from './pg-tools.service';
import { RestoreTesterService } from './restore-tester.service';

/**
 * The backup target of this server: the folder BACKUP_LOCAL_DIR (BACKUP_TARGET=local is the only kind today; the off-site copy is a
 * second copy of these files, sent by `BackupOffsiteService`). A folder that cannot be used (drive C:, the top of a drive) gives NO target, and the
 * backup then reports `configured: false` and refuses to start; it never falls back to another folder. The reason is logged (it holds
 * no secret) when backups are switched on.
 */
export function createBackupTarget(env: Env, logger: Pick<Logger, 'warn'> = new Logger('Backup')): BackupTarget | null {
  try {
    return new LocalBackupTarget({ rootDir: env.BACKUP_LOCAL_DIR });
  } catch (error) {
    if (env.BACKUP_ENABLED) logger.warn(`The backup folder cannot be used: ${(error as Error).message}`);
    return null;
  }
}

/**
 * Module 12: encrypted backups, their retention and the restore tests (design part B).
 *
 *   backup.service          one run (dump + files + manifest, encrypted), retention, the status
 *   restore-tester.service  the automatic monthly check and the manual record
 *   backup-offsite.service  the second copy on the owner's own server over SSH (off unless BACKUP_OFFSITE_SSH_* are set; offsite/)
 *   backup-jobs.service     the jobs on the one JobRunner (armed only when background work and BACKUP_ENABLED are on)
 *   backup.controller       /backups/status, /backups/run, /backups/restore-tests, /backups/restore-tests/verify
 *   pg-tools.service        the real pg_dump and pg_restore (replaceable: DUMP_SOURCE, RESTORE_LISTER)
 *   backup-audit-anchors    the other direction of the anchor: the copies of the audit head the backups hold (the newest successful
 *                           row and the manifests), registered with the audit chain so every check compares the chain with them
 *
 * The audit anchor (AUDIT_ANCHOR_PROVIDER, provided by `AuditModule`) is the audit chain's newest row, written into every manifest as
 * the outside copy of the head: every audit row that is still waiting is linked first, so the anchor includes everything written before
 * the dump starts. The backup service takes the provider as OPTIONAL, so it still works without it.
 */
@Module({
  imports: [AuditModule],
  controllers: [BackupController],
  providers: [
    BackupAuditAnchors,
    { provide: BACKUP_TARGET_TOKEN, inject: [ENV], useFactory: (env: Env) => createBackupTarget(env) },
    PgToolsRunner,
    { provide: DUMP_SOURCE, useExisting: PgToolsRunner },
    { provide: RESTORE_LISTER, useExisting: PgToolsRunner },
    { provide: OFFSITE_RUNNER, useFactory: () => createProcessRunner() },
    { provide: OFFSITE_TIMEOUTS, useValue: DEFAULT_OFFSITE_TIMEOUTS },
    BackupOffsiteService,
    BackupService,
    RestoreTesterService,
    BackupJobs,
  ],
  exports: [BackupService, RestoreTesterService],
})
export class BackupModule {}
