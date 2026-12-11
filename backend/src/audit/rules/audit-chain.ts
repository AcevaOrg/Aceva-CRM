/**
 * The tamper-evident chain of the audit log (Module 12, design 3.2 and 4.1, RECONCILIATION A.1 and B1). Pure: no Nest, no Prisma,
 * no database; the only dependency is `node:crypto`.
 *
 * How the chain works (the decision of RECONCILIATION A.1: separate tables, a service, NO trigger on `audit_log`):
 *   - `audit_log` is never touched. A service reads the rows that are not chained yet and appends one `audit_chain` entry per
 *     row, every 60 seconds and again before the nightly check. An entry is `{ seq, auditId, prevHash, hash }` with
 *     `hash = sha256(prevHash || canonicalAuditText(row))`. The first entry's `prevHash` is `GENESIS_HASH` (64 zeros).
 *   - The ORDER of the chain is the order the entries were appended (`seq`). It is never `occurred_at`: a long transaction
 *     commits its old timestamps late, so a row with an older `occurred_at` may legitimately get a higher `seq`. Nothing in
 *     this file sorts or compares `occurred_at` (it is only one of the fields inside the hash).
 *   - A nightly check (`verifyChain`) reads every chain entry together with the CURRENT content of its `audit_log` row and
 *     recomputes the links. It does NOT stop at the first break: a broken chain can never be repaired (the tables are insert-only),
 *     so a check that stopped there would never see a later change. It names the first broken `seq` and one of five reasons (the
 *     reasons of the event `audit.integrity.checked`, `AUDIT_CHAIN_FAILURE_REASONS` in packages/contracts/src/events.ts), plus the
 *     newest broken `seq` and how many are broken:
 *
 *       hash_mismatch       a row was changed (or an entry's own hash was edited): its recomputed hash differs from the stored one
 *       prev_hash_mismatch  the link is broken: an entry's `prevHash` is not the hash of the entry before it (a reordering, an
 *                           inserted entry, a hash rewritten without the next one)
 *       gap                 an entry or a row is missing: `seq` is not the next number, or an entry's `audit_log` row is gone
 *       truncated           the chain is shorter than the outside anchor says it was (rows were cut off the end)
 *       anchor_mismatch     the hash at the anchor's `seq` is not the anchored hash (the chain was rewritten and re-hashed)
 *
 *     The task text names these `row_changed`, `chain_broken`, `row_missing`, `truncated`, `anchor_mismatch`; the words of the
 *     event contract win, so they are the ones stored and emitted. Mapping: row_changed = hash_mismatch, chain_broken =
 *     prev_hash_mismatch, row_missing = gap.
 *   - The OUTSIDE ANCHOR is the head (`headSeq`, `headHash`) written somewhere an attacker with database access cannot reach:
 *     the previous check row, each backup manifest and the Owner's daily email. Because the hash is not keyed, someone who can
 *     write to the database could re-hash the whole chain from a changed row; only the anchor exposes that (`anchor_mismatch`),
 *     and only the anchor exposes cut-off rows at the end (`truncated`). Without an anchor (the very first check) those two
 *     cannot be detected, which the caller must accept.
 *
 * The canonical text of a row is a FROZEN format (a test pins a known answer): the fields in this exact order, each as `-` for
 * null or `<length>:<value>` (length in characters, i.e. code points), joined by `|`:
 *   id, occurredAt (UTC, `YYYY-MM-DDTHH:MM:SS.mmmZ`), actorId, action, targetType, targetId, outcome, reason, details, ip,
 *   userAgent, requestId
 * `details` is its canonical JSON (keys sorted at every level, no spaces). The length prefix makes null, the empty string and a
 * value that contains `|` unambiguous. The format is the one M12's design gave for a SQL function, so a SQL copy can reproduce it.
 *
 * Signatures chosen where the design left them open: `verifyChain(rows, { anchor })` takes `{ entry, row }` pairs (row = the
 * current `audit_log` content, or null when that row no longer exists) in any order (it sorts by `seq`), and answers with the
 * columns of an integrity-check row, `{ ok, rows, headSeq, headHash, brokenAtSeq, reason }`, and the extent of a break,
 * `{ newestBrokenAtSeq, brokenRows }`.
 */
import { createHash } from 'node:crypto';

/** Why a check of the chain failed. The same five words as `AUDIT_CHAIN_FAILURE_REASONS` in the events contract (a test compares). */
export const CHAIN_FAILURE_REASONS = ['hash_mismatch', 'prev_hash_mismatch', 'gap', 'truncated', 'anchor_mismatch'] as const;
export type ChainFailureReason = (typeof CHAIN_FAILURE_REASONS)[number];

/** The `prevHash` of the first chain entry: 64 zeros. */
export const GENESIS_HASH = '0'.repeat(64);

const HASH_PATTERN = /^[0-9a-f]{64}$/;

/** True for a SHA-256 written as 64 lower-case hex characters. */
export function isChainHash(value: unknown): value is string {
  return typeof value === 'string' && HASH_PATTERN.test(value);
}

/** The columns of an `audit_log` row that the hash covers (every stored column). */
export interface AuditRowFields {
  id: string;
  /** The instant the row was written (millisecond precision, as the database stores it). A Date or an ISO text. */
  occurredAt: Date | string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  outcome: 'success' | 'denied';
  reason: string | null;
  /** The JSON details, or null/undefined when the row has none. */
  details?: unknown;
  ip: string | null;
  userAgent: string | null;
  requestId: string | null;
}

/** One row of the `audit_chain` table. */
export interface ChainEntry {
  /** 1-based, no gaps: the position in the chain. */
  seq: number;
  auditId: string;
  prevHash: string;
  hash: string;
}

/** The head of the chain: what is written outside the database. `headSeq` 0 means nothing was chained yet. */
export interface ChainAnchor {
  headSeq: number;
  headHash: string;
}

/* ------------------------------------------------------------------ canonical text */

/** Number of characters (code points), as SQL `length(text)` counts them. */
function characters(value: string): number {
  return Array.from(value).length;
}

function field(value: string | null): string {
  return value === null ? '-' : `${characters(value)}:${value}`;
}

/**
 * The canonical JSON text of a value: object keys sorted (by code unit) at every level, array order kept, no white space,
 * a property whose value is undefined left out, an undefined array item written as null. Numbers must be finite (written the
 * way JavaScript prints them); a bigint, a function, a symbol or a non-finite number is refused with a TypeError.
 */
export function canonicalDetails(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  switch (typeof value) {
    case 'string':
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError(`A non-finite number cannot be hashed: ${value}`);
      return String(value);
    case 'object': {
      if (Array.isArray(value)) return `[${value.map((item) => canonicalDetails(item)).join(',')}]`;
      const record = value as Record<string, unknown>;
      const parts = Object.keys(record)
        .sort()
        .filter((key) => record[key] !== undefined)
        .map((key) => `${JSON.stringify(key)}:${canonicalDetails(record[key])}`);
      return `{${parts.join(',')}}`;
    }
    default:
      throw new TypeError(`A ${typeof value} cannot be hashed`);
  }
}

/** The instant as UTC text with milliseconds. A bad date is refused (RangeError): a row with no valid time cannot be chained. */
function instantText(value: Date | string): string {
  const at = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(at.getTime())) throw new RangeError(`Not a valid instant: ${String(value)}`);
  return at.toISOString();
}

/** The canonical text of one audit row (a frozen format; see the header). */
export function canonicalAuditText(row: AuditRowFields): string {
  const detailsText = row.details === null || row.details === undefined ? null : canonicalDetails(row.details);
  return [
    field(row.id),
    field(instantText(row.occurredAt)),
    field(row.actorId),
    field(row.action),
    field(row.targetType),
    field(row.targetId),
    field(row.outcome),
    field(row.reason),
    field(detailsText),
    field(row.ip),
    field(row.userAgent),
    field(row.requestId),
  ].join('|');
}

function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** SHA-256 (64 lower-case hex characters) of the canonical text of a row: the row's own fingerprint, independent of its place. */
export function auditRowHash(row: AuditRowFields): string {
  return sha256Hex(canonicalAuditText(row));
}

/** The chain link: `sha256(prevHash || canonicalAuditText(row))`. `prevHash` must be 64 hex characters (so the join is unambiguous). */
export function linkHash(prevHash: string, row: AuditRowFields): string {
  if (!isChainHash(prevHash)) throw new RangeError('prevHash must be 64 lower-case hex characters');
  return sha256Hex(prevHash + canonicalAuditText(row));
}

/* ------------------------------------------------------------------ appending */

/**
 * The entries for rows that are not chained yet, continuing from the current head (`null` = an empty chain, start at the
 * genesis). The order of `rows` IS the chain order: the caller decides it (normally oldest `occurred_at` first, then id) and
 * the verifier never looks at it again.
 */
export function extendChain(head: { seq: number; hash: string } | null, rows: readonly AuditRowFields[]): ChainEntry[] {
  let seq = head?.seq ?? 0;
  let prev = head?.hash ?? GENESIS_HASH;
  const out: ChainEntry[] = [];
  for (const row of rows) {
    const hash = linkHash(prev, row);
    seq += 1;
    out.push({ seq, auditId: row.id, prevHash: prev, hash });
    prev = hash;
  }
  return out;
}

/* ------------------------------------------------------------------ verifying */

/** A chain entry with the CURRENT content of its audit row (null when that row is gone). */
export interface ChainedRow {
  entry: ChainEntry;
  row: AuditRowFields | null;
}

/** The answer of a check: the columns of an integrity-check row, and what the `audit.integrity.checked` event carries. */
export interface ChainVerdict {
  ok: boolean;
  /** Chain entries seen. */
  rows: number;
  headSeq: number | null;
  headHash: string | null;
  /** The FIRST broken `seq`; null when ok. */
  brokenAtSeq: number | null;
  /** Why the first broken one is broken; null when ok. */
  reason: ChainFailureReason | null;
  /** The newest (highest) broken `seq`: the same as `brokenAtSeq` while only one is broken; null when ok. */
  newestBrokenAtSeq: number | null;
  /** How many numbers are broken: every entry that fails, every missing number, and an anchor's number if not already counted. 0 when ok. */
  brokenRows: number;
}

interface Failure {
  seq: number;
  reason: ChainFailureReason;
}

/**
 * What is wrong with one entry that is present, or null. `expectedPrevHash` is the STORED hash of the entry before it, broken or not
 * (so one break does not make every later entry look broken); null when that entry is missing, because the link cannot be checked
 * then (the entry is still checked against its own recorded hash).
 */
export function entryFailure(entry: ChainEntry, row: AuditRowFields | null, expectedPrevHash: string | null): ChainFailureReason | null {
  if (row === null) return 'gap';
  if (!isChainHash(entry.prevHash) || (expectedPrevHash !== null && entry.prevHash !== expectedPrevHash)) return 'prev_hash_mismatch';
  if (!isChainHash(entry.hash) || entry.auditId !== row.id || linkHash(entry.prevHash, row) !== entry.hash) return 'hash_mismatch';
  return null;
}

/**
 * Verifies the whole chain from the genesis. Rules, in the order they are applied to each entry (sorted by `seq`, the array's own
 * order does not matter):
 *   1. `seq` must be the next number (1 for the first), else `gap` (at each missing number; a repeated number is reported at itself);
 *   2. the audit row must still exist, else `gap`;
 *   3. `prevHash` must be the stored hash of the entry before it (the genesis for the first), else `prev_hash_mismatch` (not asked of
 *      the entry right after a missing number);
 *   4. the stored hash must equal `sha256(prevHash || canonical(row))` and the row's id must be the entry's `auditId`, else `hash_mismatch`.
 * Every entry is checked, also after a failure. The first failure by `seq` gives `brokenAtSeq` and `reason`. Then the anchor (when
 * given): fewer entries than `anchor.headSeq` is `truncated` (reported at the last entry that is left, 0 when none is); a different
 * hash at `anchor.headSeq` is `anchor_mismatch`. The smaller `seq` wins, and on a tie the row-level failure does. The anchor's number
 * also counts for the newest broken one, and for the count when no entry rule already counted it. An empty chain with no anchor is fine.
 */
export function verifyChain(rows: readonly ChainedRow[], options: { anchor?: ChainAnchor | null } = {}): ChainVerdict {
  const sorted = [...rows].sort((a, b) => a.entry.seq - b.entry.seq);
  const last = sorted.length > 0 ? sorted[sorted.length - 1].entry : null;

  const walked: Failure[] = []; // in increasing order of seq
  let prevSeq = 0;
  let prevHash = GENESIS_HASH;
  for (const { entry, row } of sorted) {
    if (entry.seq <= prevSeq) {
      walked.push({ seq: entry.seq, reason: 'gap' });
      continue;
    }
    for (let missing = prevSeq + 1; missing < entry.seq; missing++) walked.push({ seq: missing, reason: 'gap' });
    const reason = entryFailure(entry, row, entry.seq === prevSeq + 1 ? prevHash : null);
    if (reason !== null) walked.push({ seq: entry.seq, reason });
    prevSeq = entry.seq;
    prevHash = entry.hash;
  }

  const walk: Failure | null = walked[0] ?? null;
  const anchored = options.anchor ? anchorFailure(sorted, options.anchor) : null;
  const failure = walk !== null && (anchored === null || walk.seq <= anchored.seq) ? walk : anchored;
  const broken = new Set(walked.map((f) => f.seq));
  if (anchored !== null) broken.add(anchored.seq);

  return {
    ok: failure === null,
    rows: sorted.length,
    headSeq: last ? last.seq : null,
    headHash: last ? last.hash : null,
    brokenAtSeq: failure ? failure.seq : null,
    reason: failure ? failure.reason : null,
    newestBrokenAtSeq: broken.size > 0 ? [...broken].reduce((a, b) => Math.max(a, b)) : null,
    brokenRows: broken.size,
  };
}

/** `truncated` or `anchor_mismatch` against the outside anchor, or null when the chain agrees with it. */
function anchorFailure(sorted: readonly ChainedRow[], anchor: ChainAnchor): Failure | null {
  if (anchor.headSeq <= 0) return null;
  const headSeq = sorted.length > 0 ? sorted[sorted.length - 1].entry.seq : 0;
  if (headSeq < anchor.headSeq) return { seq: headSeq, reason: 'truncated' };
  const at = sorted.find((item) => item.entry.seq === anchor.headSeq);
  if (at !== undefined && at.entry.hash !== anchor.headHash) return { seq: anchor.headSeq, reason: 'anchor_mismatch' };
  return null;
}

/* ------------------------------------------------------------------ anchors and alerts */

/** The head of a chain as an anchor (null for an empty chain: nothing to anchor yet). */
export function anchorOf(entries: readonly ChainEntry[]): ChainAnchor | null {
  if (entries.length === 0) return null;
  let head = entries[0];
  for (const e of entries) if (e.seq > head.seq) head = e;
  return { headSeq: head.seq, headHash: head.hash };
}

export function sameAnchor(a: ChainAnchor | null, b: ChainAnchor | null): boolean {
  if (a === null || b === null) return a === b;
  return a.headSeq === b.headSeq && a.headHash === b.headHash;
}

/** The first 12 characters of a hash, as the screen and the email show it. */
export function shortHash(hash: string): string {
  return hash.slice(0, 12);
}

/**
 * The line written into every backup manifest and the Owner's daily email, so the head also exists outside the database:
 * "Audit log head: row 1,204, hash 3fa9c2e41b07". Only the short hash is printed here; the manifest holds both full values.
 */
export function anchorLine(anchor: ChainAnchor | null): string {
  if (anchor === null) return 'Audit log head: no rows chained yet';
  return `Audit log head: row ${String(anchor.headSeq).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}, hash ${shortHash(anchor.headHash)}`;
}

/** What the screen says about a failed check ("Chain broken at row 57: ..."). */
export function describeChainFailure(reason: ChainFailureReason, seq: number): string {
  switch (reason) {
    case 'hash_mismatch':
      return `Chain broken at row ${seq}: the row was changed after it was recorded`;
    case 'prev_hash_mismatch':
      return `Chain broken at row ${seq}: the link to the row before it does not match`;
    case 'gap':
      return `Chain broken at row ${seq}: a row is missing`;
    case 'truncated':
      return `Chain cut short after row ${seq}: rows at the end were removed`;
    case 'anchor_mismatch':
      return `Chain broken at row ${seq}: the chain no longer matches the copy kept outside the database`;
  }
}

/** One alert per distinct broken row, not one per night: false when this break was already alerted. */
export function shouldAlertChainBreak(check: Pick<ChainVerdict, 'ok' | 'brokenAtSeq'>, alertedSeqs: Iterable<number>): boolean {
  if (check.ok || check.brokenAtSeq === null) return false;
  for (const seq of alertedSeqs) if (seq === check.brokenAtSeq) return false;
  return true;
}
