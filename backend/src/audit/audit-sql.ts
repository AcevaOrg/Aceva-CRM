import { Prisma } from '../generated/prisma/client';
import type { AuditRowFields } from './rules/audit-chain';
import { hashableFields } from './rules/audit-hashable';

/**
 * How an `audit_log` row is read by the chain service (to hash it) and by the search (to show it). The same select and the same
 * conversion are used by both, so the text the chain hashed is the text the check hashes again.
 *
 * The time is read as the seconds since 1970 that PostgreSQL itself writes (they keep a date before our era or after the year 9999
 * apart from an ordinary one, and do not depend on a time zone or date style), and `details` as the text PostgreSQL writes for the
 * jsonb value. Both become JavaScript values in `rules/audit-hashable.ts`, never by a driver's own guess.
 */
export interface AuditLogSqlRow {
  id: string;
  occurred_epoch: string;
  actor_id: string | null;
  action: string;
  target_type: string;
  target_id: string | null;
  outcome: 'success' | 'denied';
  reason: string | null;
  details_text: string | null;
  ip: string | null;
  user_agent: string | null;
  request_id: string | null;
}

/** The columns of an audit row, for a query whose table alias is `l`. */
export const AUDIT_LOG_COLUMNS = Prisma.sql`l.id AS id,
  extract(epoch FROM l.occurred_at)::text AS occurred_epoch,
  l.actor_id AS actor_id, l.action AS action, l.target_type AS target_type, l.target_id AS target_id, l.outcome::text AS outcome,
  l.reason AS reason, l.details::text AS details_text, l.ip AS ip, l.user_agent AS user_agent, l.request_id AS request_id`;

/** The fields the hash covers, from a row read with `AUDIT_LOG_COLUMNS`. Never throws, whatever the row holds. */
export function auditFieldsOf(row: AuditLogSqlRow): AuditRowFields {
  return hashableFields({
    id: row.id,
    occurredEpoch: row.occurred_epoch,
    actorId: row.actor_id,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    outcome: row.outcome,
    reason: row.reason,
    detailsText: row.details_text,
    ip: row.ip,
    userAgent: row.user_agent,
    requestId: row.request_id,
  });
}
