/**
 * Optimistic concurrency of the settings (Module 12, design 5.5 and 4.5 `staleCheck`). Pure: no Nest, no Prisma, no database.
 *
 * Every stored section has a `version`: 0 while no row exists, 1 after the first save, then +1 for each change. The screen sends back the
 * version it read; the server compares it with the stored one inside the transaction that writes (the write itself is
 * `UPDATE ... WHERE section = $1 AND version = $2`, or an `INSERT ... ON CONFLICT DO NOTHING` for the first save, and zero rows written
 * means a conflict, so two people saving at the same moment cannot both win). A mismatch is `409 version_conflict`, and the answer
 * carries the stored version and values so the screen can reload and say "someone else changed this".
 *
 * (RECONCILIATION B4 allows the version column to be dropped in favour of `updated_at`; this rule then compares two timestamps' epoch
 * milliseconds instead: pass them as the numbers.)
 */

export type VersionCheck =
  | { ok: true; next: number }
  | { ok: false; status: 409; code: 'version_conflict'; message: string; currentVersion: number };

export const VERSION_CONFLICT_MESSAGE = 'Someone else changed this setting. Reload to see the latest values, then make your change again.';

/** The version of a stored row: 0 when there is none. */
export function currentVersionOf(row: { version: number } | null | undefined): number {
  return row === null || row === undefined ? 0 : row.version;
}

/** Compares the version the person read with the stored one. The next version is the stored one plus 1. */
export function checkVersion(expected: number, current: number): VersionCheck {
  if (!Number.isSafeInteger(expected) || expected < 0 || !Number.isSafeInteger(current) || current < 0) {
    return { ok: false, status: 409, code: 'version_conflict', message: VERSION_CONFLICT_MESSAGE, currentVersion: Number.isSafeInteger(current) && current >= 0 ? current : 0 };
  }
  if (expected !== current) return { ok: false, status: 409, code: 'version_conflict', message: VERSION_CONFLICT_MESSAGE, currentVersion: current };
  return { ok: true, next: current + 1 };
}
