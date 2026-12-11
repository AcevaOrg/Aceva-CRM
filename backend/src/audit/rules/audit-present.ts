/**
 * One audit row as the viewer may see it: redacted first, then classified, summarised and turned into field changes. Pure: no Nest, no
 * Prisma, no database. The search answer and the CSV export both go through `presentAuditRow`, so the redaction cannot be forgotten on
 * one of the two paths and the summary can never be built from details that still hold a secret.
 *
 * The rows a viewer may not see at all (finance and pay rows for someone without those rights) are removed by the database query
 * (`audit-search.ts`, `excludedForViewer`), not here, so paging and counts do not leak them either.
 */
import { changesFromAudit, type FieldDiff } from '../../activity/rules/activity-changes';
import { classifyAudit, summarizeAudit, type AuditCategory, type AuditModule, type AuditOutcome } from './audit-classify';
import { redactDetails, redactText, type RedactRights } from './audit-redact';

/** An `audit_log` row joined with its actor's Emp-ID and its chain entry (both null while the row is not chained yet). */
export interface RawAuditRow {
  id: string;
  occurredAt: Date | string;
  /** The Emp-ID of the actor (never the internal id); null for the system or someone not logged in. */
  actorEmpId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  outcome: AuditOutcome;
  reason: string | null;
  details: unknown;
  ip: string | null;
  requestId: string | null;
  seq: number | null;
  hash: string | null;
  prevHash: string | null;
}

/** What the screen and the export show. Names follow the mock contract (`AuditRecord`) plus the live additions. */
export interface PresentedAuditRow {
  id: string;
  /** Position in the chain; null until the row is chained (within a minute of being written). */
  seq: number | null;
  /** ISO UTC. */
  at: string;
  /** An Emp-ID, or "system". */
  empId: string;
  module: AuditModule;
  action: AuditCategory;
  rawAction: string;
  outcome: AuditOutcome;
  recordType: string;
  recordId: string | null;
  summary: string;
  changes: FieldDiff[];
  reason: string | null;
  ip: string | null;
  requestId: string | null;
  hash: string | null;
  prevHash: string | null;
  /** How many details fields were removed for this viewer (key names are not shown). */
  hiddenFields: number;
}

function isoOf(at: Date | string): string {
  const d = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(d.getTime())) throw new RangeError(`Not a valid instant: ${String(at)}`);
  return d.toISOString();
}

/** Redacts, classifies, summarises and diffs one row for a viewer with these rights. */
export function presentAuditRow(row: RawAuditRow, rights: RedactRights): PresentedAuditRow {
  const { value: details, hidden } = redactDetails(row.details, rights);
  const reason = redactText(row.reason);
  const { module, category } = classifyAudit(row.action, row.outcome);
  return {
    id: row.id,
    seq: row.seq,
    at: isoOf(row.occurredAt),
    empId: row.actorEmpId ?? 'system',
    module,
    action: category,
    rawAction: row.action,
    outcome: row.outcome,
    recordType: row.targetType,
    recordId: row.targetId,
    summary: summarizeAudit({ action: row.action, targetType: row.targetType, targetId: row.targetId, outcome: row.outcome, reason, details }),
    changes: changesFromAudit(details),
    reason,
    ip: row.ip,
    requestId: row.requestId,
    hash: row.hash,
    prevHash: row.prevHash,
    hiddenFields: hidden.length,
  };
}
