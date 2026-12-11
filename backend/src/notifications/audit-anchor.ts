/**
 * The audit chain's outside anchor, as the daily summary uses it: the Owner's summary email carries one line with the newest chained
 * audit row (its number, its SHA-256 hash and how many rows are chained), a copy of the chain head kept OUTSIDE the database: a log
 * that is rewritten afterwards no longer matches what the Owner already received.
 *
 * There is ONE anchor token for the whole application, the audit module's own (`audit/audit-anchor.ts`), provided and exported by
 * `AuditModule` and shared with the backup (which writes the same head into each manifest). The daily summary injects it with
 * `@Optional()`: without a provider it reads the newest row of `audit_integrity_checks` (head seq, head hash, rows of every check).
 */
export { AUDIT_ANCHOR_PROVIDER, type AuditAnchor, type AuditAnchorProvider } from '../audit/audit-anchor';
