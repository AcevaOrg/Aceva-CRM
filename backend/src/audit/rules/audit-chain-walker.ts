/**
 * The streaming form of `verifyChain` (Module 12, the integrity check). Pure: no Nest, no Prisma, no database.
 *
 * `verifyChain` takes every chain entry (with the current content of its audit row) in one array. The real check cannot do that:
 * the log grows by thousands of rows a day and a check must never hold millions of rows in memory. `ChainWalker` applies EXACTLY the
 * same rules one entry at a time, in `seq` order (the database sends them in that order, a batch at a time), and keeps only a few
 * numbers. Rules, in the order they are applied to each entry (the same four as `verifyChain`):
 *   1. `seq` must be the next number (1 for the first), else `gap` (at each missing number);
 *   2. the audit row must still exist, else `gap`;
 *   3. `prevHash` must be the stored hash of the entry before it (the genesis for the first), else `prev_hash_mismatch` (not asked of
 *      the entry right after a missing number);
 *   4. the stored hash must equal `sha256(prevHash || canonical(row))` and the row's id must be the entry's `auditId`, else `hash_mismatch`.
 * EVERY entry is checked, also after a failure: a broken chain can never be repaired, so a walk that stopped at the first break would
 * never see a later change. The first failure gives the place and the reason; the newest broken number and the number of broken ones
 * are kept as well. Then every outside anchor is applied: fewer entries than the anchor's `headSeq` is `truncated` (at the last entry
 * left, 0 when none), a different hash at the anchor's `headSeq` is `anchor_mismatch`. The smallest broken `seq` is the place; on a
 * tie the row-level failure wins, then the anchor that was given first. A failed anchor's number also counts for the newest broken one,
 * and once for the count when no entry rule already counted it.
 *
 * A test feeds this walker and `verifyChain` the same thousands of randomly damaged chains and requires the same answer, so the two
 * cannot drift apart.
 */
import { entryFailure, GENESIS_HASH, type AuditRowFields, type ChainAnchor, type ChainEntry, type ChainFailureReason, type ChainVerdict } from './audit-chain';

interface Failure {
  seq: number;
  reason: ChainFailureReason;
}

/** The verdict of a walk and, when an outside anchor was what failed, which one (so the check row can say which copy it was compared with). */
export interface WalkVerdict extends ChainVerdict {
  /** The anchor that exposed the first failure, or null when the first failure is inside the chain (or there is none). */
  failedAnchor: ChainAnchor | null;
}

export class ChainWalker {
  private count = 0;
  private prevSeq = 0;
  private prevHash = GENESIS_HASH;
  /** The first broken number and why. Only this, the newest one and the count are kept, however many are broken. */
  private first: Failure | null = null;
  private newest: number | null = null;
  private brokenCount = 0;
  private lastSeq: number | null = null;
  private lastHash: string | null = null;
  /** True when the newest entry pushed failed a rule (a truncation is reported at that entry). */
  private lastFailed = false;
  /** The hash found at each wanted anchor number (only those numbers are remembered). */
  private readonly seenAt = new Map<number, string>();
  /** The wanted anchor numbers whose entry failed a rule. */
  private readonly failedAt = new Set<number>();
  private readonly wanted: ReadonlySet<number>;

  constructor(private readonly anchors: readonly ChainAnchor[] = []) {
    this.wanted = new Set(anchors.filter((a) => a.headSeq > 0).map((a) => a.headSeq));
  }

  /** Entries seen so far. */
  get rows(): number {
    return this.count;
  }

  /** True once an entry failed the walk (the walk goes on: later entries are checked too). */
  get broken(): boolean {
    return this.first !== null;
  }

  /** The next entry, in strictly increasing `seq` order. `row` is the current content of its audit row, or null when that row is gone. */
  push(entry: ChainEntry, row: AuditRowFields | null): void {
    if (this.lastSeq !== null && entry.seq <= this.lastSeq) throw new RangeError(`Chain entries must arrive in increasing seq order (${entry.seq} after ${this.lastSeq})`);
    this.count += 1;
    this.lastSeq = entry.seq;
    this.lastHash = entry.hash;
    if (this.wanted.has(entry.seq)) this.seenAt.set(entry.seq, entry.hash);

    if (entry.seq > this.prevSeq + 1) this.mark(this.prevSeq + 1, entry.seq - this.prevSeq - 1, 'gap'); // the missing numbers
    // `entry.seq <= prevSeq` is only possible for a first entry numbered 0 or less.
    const reason: ChainFailureReason | null =
      entry.seq <= this.prevSeq ? 'gap' : entryFailure(entry, row, entry.seq === this.prevSeq + 1 ? this.prevHash : null);
    this.lastFailed = reason !== null;
    if (reason !== null) {
      this.mark(entry.seq, 1, reason);
      if (this.wanted.has(entry.seq)) this.failedAt.add(entry.seq);
    }
    // The next link is checked against what is STORED for this entry, whether it passed or not.
    this.prevSeq = entry.seq;
    this.prevHash = entry.hash;
  }

  /** `howMany` broken numbers from `from` on. They arrive in increasing order. */
  private mark(from: number, howMany: number, reason: ChainFailureReason): void {
    this.first ??= { seq: from, reason };
    this.newest = from + howMany - 1;
    this.brokenCount += howMany;
  }

  /** The verdict over everything pushed. Can be called more than once. */
  finish(): WalkVerdict {
    let anchored: (Failure & { anchor: ChainAnchor }) | null = null;
    let newest = this.newest;
    /** Broken numbers that only an anchor shows (several copies can disagree at the same number: it counts once). */
    const anchorOnly = new Set<number>();
    for (const anchor of this.anchors) {
      const failure = this.anchorFailure(anchor);
      if (failure === null) continue;
      if (anchored === null || failure.seq < anchored.seq) anchored = { ...failure, anchor };
      if (newest === null || failure.seq > newest) newest = failure.seq;
      const counted = this.failedAt.has(failure.seq) || (this.lastFailed && failure.seq === this.lastSeq);
      if (!counted) anchorOnly.add(failure.seq);
    }
    const useWalk = this.first !== null && (anchored === null || this.first.seq <= anchored.seq);
    const failure: Failure | null = useWalk ? this.first : anchored;
    return {
      ok: failure === null,
      rows: this.count,
      headSeq: this.lastSeq,
      headHash: this.lastHash,
      brokenAtSeq: failure ? failure.seq : null,
      reason: failure ? failure.reason : null,
      newestBrokenAtSeq: newest,
      brokenRows: this.brokenCount + anchorOnly.size,
      failedAnchor: !useWalk && anchored !== null ? anchored.anchor : null,
    };
  }

  private anchorFailure(anchor: ChainAnchor): Failure | null {
    if (anchor.headSeq <= 0) return null;
    const headSeq = this.lastSeq ?? 0;
    if (headSeq < anchor.headSeq) return { seq: headSeq, reason: 'truncated' };
    const found = this.seenAt.get(anchor.headSeq);
    if (found !== undefined && found !== anchor.headHash) return { seq: anchor.headSeq, reason: 'anchor_mismatch' };
    return null;
  }
}
