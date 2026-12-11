/**
 * What the chain check results mean to the rest of the system (Module 12). Pure: no Nest, no Prisma, no database.
 *
 *   - `integrityView`        the answer of `GET /audit/integrity` from the newest check row (status ok, broken or never_checked), how
 *                            old that check is and how many audit rows still wait to be chained;
 *   - `anchorsFor`           which outside copies of the head the next check compares the chain with;
 *   - `shouldWriteFailureRow` whether a failed check writes the audit row `audit.integrity.failed` (once per distinct break, so a
 *                            break that stays unfixed does not add a row to the log every night; a change of the first or newest broken
 *                            number, of the reason or of the count is a new one);
 *   - `failureRowDetails`    the numbers and words of that row (never a row's content);
 *   - `extentFromFailureRow` the newest broken number and the count read back from that row (a check row has no column for them);
 *   - `integrityEventPayload` the payload of the event `audit.integrity.checked` (no row data, no Emp-ID, no UUID).
 */
import type { AuditIntegrityView } from '@aceva/contracts';
import { isChainHash, type ChainAnchor, type ChainFailureReason, type ChainVerdict } from './audit-chain';

/** The columns of a check row that the status needs. */
export interface CheckRowFacts {
  checkedAt: Date;
  ok: boolean;
  rowsChecked: number;
  headSeq: number | null;
  headHash: string | null;
  brokenAtSeq: number | null;
  reason: string | null;
}

const REASONS: readonly ChainFailureReason[] = ['hash_mismatch', 'prev_hash_mismatch', 'gap', 'truncated', 'anchor_mismatch'];
const isReason = (value: string | null): value is ChainFailureReason => value !== null && (REASONS as readonly string[]).includes(value);

/** How far a broken chain is broken, besides the first broken number that the check row holds. */
export interface BreakExtent {
  newestBrokenAtSeq: number;
  brokenRows: number;
}

/**
 * The extent of a failed check's break, from the details of the newest `audit.integrity.failed` row. Such a row is written whenever
 * the first or newest broken number, the reason or the count changes, so the newest one describes the newest failed check. Null when
 * it does not (another place or reason, an older row without these numbers, or numbers that make no sense).
 */
export function extentFromFailureRow(details: unknown, check: Pick<CheckRowFacts, 'brokenAtSeq' | 'reason'>): BreakExtent | null {
  if (details === null || typeof details !== 'object' || Array.isArray(details)) return null;
  const { brokenAtSeq, reason, newestBrokenAtSeq, brokenRows } = details as Record<string, unknown>;
  if (check.brokenAtSeq === null || brokenAtSeq !== check.brokenAtSeq || reason !== check.reason) return null;
  if (typeof newestBrokenAtSeq !== 'number' || !Number.isSafeInteger(newestBrokenAtSeq) || newestBrokenAtSeq < check.brokenAtSeq) return null;
  if (typeof brokenRows !== 'number' || !Number.isSafeInteger(brokenRows) || brokenRows < 1) return null;
  return { newestBrokenAtSeq, brokenRows };
}

/** What the status needs besides the newest check row. */
export interface IntegrityFacts {
  now: Date;
  /** Audit rows that are not linked into the chain yet. */
  waitingRows: number;
  /** The extent of the break, when the newest check failed and it is known. */
  extent?: BreakExtent | null;
}

const HOUR_MS = 3_600_000;

/**
 * The status of the log for the screen and for the CTO: `never_checked` before the first check, `broken` when the newest check failed,
 * else `ok`. The view carries the head (the anchor), never a row. `checkAgeHours` (whole hours since that check) and `waitingRows`
 * show a nightly check or a chaining job that has stopped.
 */
export function integrityView(latest: CheckRowFacts | null, facts: IntegrityFacts): AuditIntegrityView {
  const { waitingRows } = facts;
  if (latest === null) return { status: 'never_checked', ok: true, checkedAt: null, rows: 0, headSeq: null, headHash: null, checkAgeHours: null, waitingRows };
  const head = latest.headSeq !== null && latest.headHash !== null && isChainHash(latest.headHash) ? { headSeq: latest.headSeq, headHash: latest.headHash } : { headSeq: null, headHash: null };
  const checkAgeHours = Math.max(0, Math.floor((facts.now.getTime() - latest.checkedAt.getTime()) / HOUR_MS));
  const base = { checkedAt: latest.checkedAt.toISOString(), rows: latest.rowsChecked, checkAgeHours, waitingRows, ...head };
  if (latest.ok) return { status: 'ok', ok: true, ...base };
  const extent = facts.extent ? { newestBrokenAt: facts.extent.newestBrokenAtSeq, brokenRows: facts.extent.brokenRows } : {};
  // A failed check always has a place and a reason (a database check says so); this keeps the answer valid even if one were missing.
  return { status: 'broken', ok: false, ...base, brokenAt: latest.brokenAtSeq ?? 0, reason: isReason(latest.reason) ? latest.reason : 'hash_mismatch', ...extent };
}

/** An outside copy of the head, and where it came from (the column `anchor_source` of the check row). */
export interface SourcedAnchor extends ChainAnchor {
  source: 'previous_check' | 'backup';
}

/**
 * The anchors a check compares with, in order: the head of the newest check that PASSED (a failed check must not replace the anchor that
 * exposed it, or the second night would find nothing), then every copy the backups hold (the newest successful `backup_runs` row and
 * the backup manifests; one value or a list, the same copy given twice counts once). A missing or empty anchor (head 0, no hash) is
 * left out.
 */
export function anchorsFor(lastGood: { headSeq: number | null; headHash: string | null } | null, backup?: ChainAnchor | readonly ChainAnchor[] | null): SourcedAnchor[] {
  const out: SourcedAnchor[] = [];
  if (lastGood && lastGood.headSeq !== null && lastGood.headSeq > 0 && lastGood.headHash !== null && isChainHash(lastGood.headHash)) {
    out.push({ headSeq: lastGood.headSeq, headHash: lastGood.headHash, source: 'previous_check' });
  }
  const copies: readonly ChainAnchor[] = !backup ? [] : 'headSeq' in backup ? [backup] : backup;
  const seen = new Set<string>();
  for (const copy of copies) {
    if (!(copy.headSeq > 0) || !isChainHash(copy.headHash)) continue;
    const key = `${copy.headSeq}:${copy.headHash}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ headSeq: copy.headSeq, headHash: copy.headHash, source: 'backup' });
  }
  return out;
}

/** Which anchor the check row records: the one that exposed the failure, else the newest copy that was compared (the highest number). */
export function recordedAnchor(anchors: readonly SourcedAnchor[], failed: ChainAnchor | null): SourcedAnchor | null {
  if (anchors.length === 0) return null;
  if (failed) {
    const hit = anchors.find((a) => a.headSeq === failed.headSeq && a.headHash === failed.headHash);
    if (hit) return hit;
  }
  return anchors.reduce((best, a) => (a.headSeq > best.headSeq ? a : best));
}

/** What the audit row of a failed check needs to decide: the verdict, and the check before it. */
export interface PreviousCheck {
  ok: boolean;
  brokenAtSeq: number | null;
  reason: string | null;
  /** The extent of that check's break; null when it is not known (the next failure then writes a row, which records it). */
  extent: BreakExtent | null;
}

/**
 * The audit row `audit.integrity.failed` is written for a failed check unless the check before it found the SAME break: the same first
 * broken number, the same reason, the same newest broken number and the same count. So one unchanged break makes one row, however many
 * nights it stays. Anything new (another change further on, one more broken row, another reason), or a break after a clean check, makes
 * a new row.
 */
export function shouldWriteFailureRow(verdict: Pick<ChainVerdict, 'ok' | 'brokenAtSeq' | 'reason' | 'newestBrokenAtSeq' | 'brokenRows'>, previous: PreviousCheck | null): boolean {
  if (verdict.ok || verdict.brokenAtSeq === null || verdict.reason === null) return false;
  if (previous === null || previous.ok || previous.extent === null) return true;
  return !(
    previous.brokenAtSeq === verdict.brokenAtSeq &&
    previous.reason === verdict.reason &&
    previous.extent.newestBrokenAtSeq === verdict.newestBrokenAtSeq &&
    previous.extent.brokenRows === verdict.brokenRows
  );
}

/** The details of the `audit.integrity.failed` row: numbers only (where it broke and how far, how many rows were read, the head). */
export function failureRowDetails(
  verdict: Pick<ChainVerdict, 'rows' | 'headSeq' | 'brokenAtSeq' | 'reason' | 'newestBrokenAtSeq' | 'brokenRows'>,
  source: string,
): Record<string, string | number | null> {
  return {
    brokenAtSeq: verdict.brokenAtSeq,
    newestBrokenAtSeq: verdict.newestBrokenAtSeq,
    brokenRows: verdict.brokenRows,
    reason: verdict.reason,
    rows: verdict.rows,
    headSeq: verdict.headSeq,
    source,
  };
}

/** The payload of `audit.integrity.checked`. */
export interface IntegrityEventPayload {
  ok: boolean;
  rows: number;
  headSeq: number | null;
  brokenAtSeq: number | null;
  reason: ChainFailureReason | null;
  /** Only on a failed check: the newest broken number and how many are broken. */
  newestBrokenAtSeq?: number;
  brokenRows?: number;
}

/** The payload of `audit.integrity.checked` (the contract `auditIntegrityCheckedV1`): no row data. */
export function integrityEventPayload(verdict: ChainVerdict): IntegrityEventPayload {
  const base = { ok: verdict.ok, rows: verdict.rows, headSeq: verdict.headSeq };
  if (verdict.ok) return { ...base, brokenAtSeq: null, reason: null };
  const extent = verdict.newestBrokenAtSeq === null ? {} : { newestBrokenAtSeq: verdict.newestBrokenAtSeq, brokenRows: verdict.brokenRows };
  return { ...base, brokenAtSeq: verdict.brokenAtSeq, reason: verdict.reason, ...extent };
}
