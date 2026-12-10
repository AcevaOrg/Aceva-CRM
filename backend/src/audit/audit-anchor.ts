/**
 * The audit chain's anchors (Module 12): the one hand-over of the chain's head between the audit module and the modules that keep or
 * hold a copy of it OUTSIDE the chain. Two directions, both defined here so that nothing in the audit module imports a module that
 * uses it (no dependency cycle):
 *
 *   OUT  `AUDIT_ANCHOR_PROVIDER`: the chain head NOW. The backup writes it into every manifest (and into `backup_runs`), the daily
 *        summary prints it in the Owner's email. `AuditModule` provides and exports it (it is built on `AuditChainService`), so both
 *        use the same instance. Both users take it as `@Optional()`.
 *
 *   IN   `OutsideAnchorSource`: copies of the head that somebody else holds, which the check compares the chain with. The backup module
 *        registers one (`BackupAuditAnchors`, with `AuditChainService.addOutsideAnchorSource` in `onModuleInit`, the same pattern as
 *        `ApprovalsInbox.register`): the head in the newest successful `backup_runs` row and the heads in the backup manifests, read
 *        through the backup target. The manifests are files outside the database: somebody who owns the database and re-computes the
 *        whole chain and removes the earlier check rows cannot rewrite them.
 */
import type { PrismaService } from '../prisma/prisma.service';
import type { Prisma } from '../generated/prisma/client';
import type { ChainAnchor } from './rules/audit-chain';

export const AUDIT_ANCHOR_PROVIDER = Symbol('AUDIT_ANCHOR_PROVIDER');

/** The newest chained audit row. Both head fields are null while nothing is chained. */
export interface AuditAnchor {
  headSeq: number | null;
  headHash: string | null;
  /** How many rows are chained, when the provider can say. */
  rows?: number;
}

export interface AuditAnchorProvider {
  /** The chain head now (rows still waiting are linked first), or null when it cannot be told. */
  head(): Promise<AuditAnchor | null>;
}

/** The connection a check runs on (the application's, or a test's transaction). */
export type AnchorReadClient = PrismaService | Prisma.TransactionClient;

export interface OutsideAnchorSource {
  /** A short name for the log, for example "backup". */
  readonly name: string;
  /**
   * Every copy of the chain head this source holds. Read only. A copy that cannot be read is left out (and logged by the source); a
   * source that throws is logged by the check, which then goes on with the other anchors.
   */
  outsideAnchors(db: AnchorReadClient): Promise<ChainAnchor[]>;
}
