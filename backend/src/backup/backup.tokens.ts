/**
 * The injection points of the backup service (Module 12). Each one is something the service USES but does not own, so a test (or a
 * later off-site target) can replace it without touching the service:
 *
 *  - BACKUP_TARGET_TOKEN: where the encrypted copies go (null when the configured folder is not usable).
 *  - DUMP_SOURCE: the program that dumps the database (pg_dump); a test passes a small stream instead.
 *  - RESTORE_LISTER: the program that lists a dump's table of contents (pg_restore --list).
 *  - AUDIT_ANCHOR_PROVIDER: OPTIONAL. The newest audit chain row (number and hash), written into every manifest as the outside
 *    anchor of the chain. The backup works without it (the anchor is then empty). It is the audit module's own token
 *    (`audit/audit-anchor.ts`, provided and exported by `AuditModule`), re-exported here next to the other injection points.
 */
import type { PgDumpRun } from './pg-dump.runner';

export { AUDIT_ANCHOR_PROVIDER, type AuditAnchor, type AuditAnchorProvider } from '../audit/audit-anchor';

export const BACKUP_TARGET_TOKEN = Symbol('BACKUP_TARGET_TOKEN');
export const DUMP_SOURCE = Symbol('BACKUP_DUMP_SOURCE');
export const RESTORE_LISTER = Symbol('BACKUP_RESTORE_LISTER');
/** The off-site copy: what starts ssh and scp, and its time limits (both replaceable). */
export const OFFSITE_RUNNER = Symbol('BACKUP_OFFSITE_RUNNER');
export const OFFSITE_TIMEOUTS = Symbol('BACKUP_OFFSITE_TIMEOUTS');

export interface DumpSource {
  /** Starts a dump of the database at this address. The password goes to the child process only. Never throws: a failure destroys the stream and rejects `done`. */
  start(databaseUrl: string): PgDumpRun;
  /** "17.12" or null when it cannot be told. */
  version(): Promise<string | null>;
}

export interface RestoreLister {
  /**
   * Feeds a decrypted dump to `pg_restore --list` and returns its text. Reads the WHOLE stream (so a failing chunk is found) even when
   * the program stops reading early. An error of the stream is passed on.
   */
  list(plain: AsyncIterable<Uint8Array>): Promise<string>;
}

