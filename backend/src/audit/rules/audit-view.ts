/**
 * The shape of one audit row on the wire (`AuditRecordView` of the contracts), made from `presentAuditRow`. Pure: no Nest, no Prisma,
 * no database. The presenter has already redacted, classified and summarised the row; this only fits it to the strict contract: empty
 * optional values are left out (not null), every text is cut to the contract's limit, and nothing the contract does not name (such as
 * the count of hidden fields) goes out. The three chain fields are all set or all null, as the contract says.
 */
import { AUDIT_CHANGE_VALUE_MAX, AUDIT_MAX_CHANGES, AUDIT_REASON_MAX, AUDIT_SUMMARY_MAX, type AuditRecordView } from '@aceva/contracts';
import type { PresentedAuditRow } from './audit-present';

/** A text cut to `max` characters (counting code points, so a pair is never cut in half), with an ellipsis when it was cut. */
export function capText(text: string, max: number): string {
  if (text.length <= max) return text;
  const points = Array.from(text);
  return points.length <= max ? text : `${points.slice(0, max - 1).join('')}…`;
}

export function auditRecordViewOf(row: PresentedAuditRow): AuditRecordView {
  const changes = row.changes.slice(0, AUDIT_MAX_CHANGES).map((c) => ({
    field: capText(c.field, 120) || 'field',
    from: capText(c.from, AUDIT_CHANGE_VALUE_MAX),
    to: capText(c.to, AUDIT_CHANGE_VALUE_MAX),
  }));
  // All three chain fields or none: a half-set row (it cannot exist, but a view must not say it) is shown as not chained.
  const chained = row.seq !== null && row.hash !== null && row.prevHash !== null;
  // The contract says a refused attempt has the category AND the outcome `denied`, and nothing else does. An action nobody has put in the
  // classifier table can end in "failed" or "refused" (category denied) while it succeeded: show it as a plain change instead.
  const action = row.outcome === 'denied' ? 'denied' : row.action === 'denied' ? 'edit' : row.action;
  return {
    id: row.id,
    seq: chained ? row.seq : null,
    at: row.at,
    empId: row.empId as AuditRecordView['empId'],
    module: row.module,
    action,
    rawAction: row.rawAction,
    outcome: row.outcome,
    recordType: capText(row.recordType, 60),
    recordId: row.recordId === null ? null : capText(row.recordId, 200),
    summary: capText(row.summary, AUDIT_SUMMARY_MAX) || 'Changed a record',
    ...(changes.length > 0 ? { changes } : {}),
    ...(row.reason ? { reason: capText(row.reason, AUDIT_REASON_MAX) } : {}),
    ...(row.ip ? { ip: capText(row.ip, 64) } : {}),
    ...(row.requestId ? { requestId: capText(row.requestId, 100) } : {}),
    hash: chained ? row.hash : null,
    prevHash: chained ? row.prevHash : null,
  };
}
