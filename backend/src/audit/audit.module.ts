import { Module } from '@nestjs/common';
import { AUDIT_ANCHOR_PROVIDER, type AuditAnchorProvider } from './audit-anchor';
import { AuditChainJobs } from './audit-chain.jobs';
import { AuditChainService } from './audit-chain.service';
import { AuditExportService } from './audit-export.service';
import { AuditQueryService } from './audit-query.service';
import { AuditController } from './audit.controller';

/**
 * Module 12, part A: the audit log. The log itself is written by `AuditService` (the access module) in the same transaction as each change;
 * this module reads it and protects it:
 *
 *   - `AuditChainService`  links every audit row into the tamper-evident chain (its own tables `audit_chain` and `audit_integrity_checks`,
 *                          no trigger and no column on `audit_log`) and checks the whole chain. EXPORTED.
 *   - `AUDIT_ANCHOR_PROVIDER` (audit-anchor.ts)  the chain head now, EXPORTED: the one anchor the backup writes into each manifest and
 *                          the daily summary prints in the Owner's email. In the other direction the backup module registers the copies
 *                          it holds (`addOutsideAnchorSource`), so every check also compares the chain with them. This module imports
 *                          neither of them (no cycle).
 *   - `AuditChainJobs`     the jobs `audit.chain` (every 60 seconds) and `audit.chain_check` (01:45 Pakistan time), registered on the one
 *                          `JobRunner`, armed only when background work is on.
 *   - `AuditQueryService`, `AuditExportService`, `AuditController`: `GET /audit`, `GET /audit/integrity`, `GET /audit/export`.
 *
 * Prisma, the audit and permission services, the outbox, the job runner, the clock, the environment and the `ExportRecorder` are global.
 */
@Module({
  controllers: [AuditController],
  providers: [
    AuditChainService,
    AuditChainJobs,
    AuditQueryService,
    AuditExportService,
    { provide: AUDIT_ANCHOR_PROVIDER, inject: [AuditChainService], useFactory: (chain: AuditChainService): AuditAnchorProvider => ({ head: () => chain.anchorHead() }) },
  ],
  exports: [AuditChainService, AUDIT_ANCHOR_PROVIDER],
})
export class AuditModule {}
