import type { Prisma } from '../generated/prisma/client';

/**
 * The per-month attendance lock (review W5): a PostgreSQL transaction-level advisory lock, one per month.
 *
 * Every path that INSERTS an attendance session (the check-in, an approved correction that adds or fixes a session) takes it
 * SHARED for the month of the session's work day, first thing in its transaction; locking the month for payroll (lockMonth) takes it
 * EXCLUSIVE before it moves the month's still-open sessions to legacy_unclosed. So a check-in and a lock of the same month never
 * interleave: either the check-in commits first and lockMonth then sees (and unclosed) its session, or the lock commits first and
 * the check-in then finds the month locked (the service re-checks inside the transaction, and the database trigger refuses it too).
 * Check-ins of the same month never wait for each other (shared locks do not conflict).
 *
 * Key namespace: `hashtextextended('attendance_month:' || 'YYYY-MM', 0)`, a 64-bit key of its own. It follows the codebase's
 * `hashtextextended('<area>:<id>', 0)` convention, so it cannot meet the other advisory locks except by a 64-bit hash collision
 * (the overlap trigger's per-person lock uses the 32-bit hashtext of the employee id).
 * Lock order: this lock is always taken BEFORE any session row is written (the overlap trigger's per-person lock comes after),
 * in every path, so the two locks cannot deadlock.
 */
export function attendanceMonthLockName(month: string): string {
  return `attendance_month:${month}`;
}

/** Takes the month lock in `tx` (held to the end of the transaction): shared for session writes, exclusive for lockMonth. */
export async function lockAttendanceMonth(tx: Prisma.TransactionClient, month: string, mode: 'shared' | 'exclusive'): Promise<void> {
  const name = attendanceMonthLockName(month);
  if (mode === 'shared') await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtextextended(${name}::text, 0))`;
  else await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${name}::text, 0))`;
}
