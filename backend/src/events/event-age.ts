/**
 * The age cutoff of the notification consumers (shared design 4.5 and 6.3, RECONCILIATION B14). Pure, no Nest and no database.
 *
 * A consumer registered later receives every event of its type that is not fully processed, so the first start of the
 * notification module would otherwise send mail and bell rows for weeks of old leave, payroll and payslip events. Both
 * notification consumers skip, and count as handled, any event older than this many hours. A fixed number, not an environment
 * variable.
 */
export const NOTIFICATION_MAX_EVENT_AGE_HOURS = 48;

const HOUR_MS = 3_600_000;

/** True when the event is older than the cutoff: exactly `maxAgeHours` old is not stale, one millisecond more is. */
export function isStaleEvent(occurredAt: Date, now: Date, maxAgeHours: number): boolean {
  return now.getTime() - occurredAt.getTime() > maxAgeHours * HOUR_MS;
}
