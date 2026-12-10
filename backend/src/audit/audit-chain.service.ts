import { Injectable, Logger } from '@nestjs/common';
import { AuditService } from '../access/audit.service';
import { OutboxService } from '../events/outbox.service';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { AuditAnchor, OutsideAnchorSource } from './audit-anchor';
import { AUDIT_LOG_COLUMNS, auditFieldsOf, type AuditLogSqlRow } from './audit-sql';
import { extendChain, type ChainAnchor, type ChainEntry, type ChainFailureReason } from './rules/audit-chain';
import { ChainWalker } from './rules/audit-chain-walker';
import { displayDetails } from './rules/audit-hashable';
import {
  anchorsFor,
  extentFromFailureRow,
  failureRowDetails,
  integrityEventPayload,
  integrityView,
  recordedAnchor,
  shouldWriteFailureRow,
  type BreakExtent,
  type CheckRowFacts,
  type SourcedAnchor,
} from './rules/audit-integrity-status';
import { AUDIT_CHAIN_BATCH_MAX, AUDIT_CHAIN_LOCK_KEY, AUDIT_CHAIN_LOOKBACK_ENTRIES, AUDIT_CHAIN_LOOKBACK_MS } from './rules/audit-schedule';

type Db = PrismaService | Prisma.TransactionClient;

/**
 * The rows the one-minute run looks at, for a query whose audit_log alias is `l`: the window starts two days before the newest chained
 * time, but never later than two days before NOW (a row somebody dates in the future must not push the window past the rows being
 * written today). An empty chain has no window (the whole backlog).
 */
function recentWindow(): Prisma.Sql {
  return Prisma.sql`AND l.occurred_at >= LEAST(
    COALESCE(
      (SELECT max(l2.occurred_at) FROM audit_log l2 WHERE l2.id IN (SELECT audit_id FROM audit_chain ORDER BY seq DESC LIMIT ${AUDIT_CHAIN_LOOKBACK_ENTRIES}::int)),
      '-infinity'::timestamptz),
    now()) - (${Math.round(AUDIT_CHAIN_LOOKBACK_MS / 1000)}::int * interval '1 second')`;
}

/** Who started a check: the nightly job, a person by hand, or the server at start-up. */
export type CheckSource = 'job' | 'manual' | 'startup';

export interface ChainPendingResult {
  /** Audit rows linked into the chain by this call. */
  chained: number;
  /** Transactions that linked at least one row. */
  batches: number;
  /** True when another run held the chain lock (this call linked nothing more and stopped; the other run is doing the work). */
  skipped: boolean;
}

/** What one run of the check found, as stored in `audit_integrity_checks`. */
export interface AuditCheckResult {
  id: string;
  ok: boolean;
  /** Chain entries read. */
  rows: number;
  headSeq: number | null;
  headHash: string | null;
  /** The first broken number; null when ok. */
  brokenAtSeq: number | null;
  reason: ChainFailureReason | null;
  /** The newest broken number; null when ok. */
  newestBrokenAtSeq: number | null;
  /** How many numbers are broken; 0 when ok. */
  brokenRows: number;
  /** The outside copy of the head this check was compared with (null on the very first check: nothing to compare with). */
  anchor: SourcedAnchor | null;
  durationMs: number;
  /** True when this check wrote the audit row `audit.integrity.failed`. */
  failureRowWritten: boolean;
}

export interface VerifyOptions {
  /** Run on this connection or transaction (the tests tamper inside a transaction they roll back). Default: the application's connection. */
  db?: Db;
  /** One more outside copy of the head to compare with, besides the previous check's and those of the registered sources (a head kept by hand). */
  backupAnchor?: ChainAnchor | null;
  /** How many chain entries are read at a time (default 5,000). */
  batchSize?: number;
}

interface ChainSqlRow extends Omit<AuditLogSqlRow, 'id' | 'occurred_epoch' | 'outcome' | 'target_type' | 'action'> {
  chain_seq: number;
  chain_audit_id: string;
  chain_prev_hash: string;
  chain_hash: string;
  /** Null when the audit row of the entry no longer exists (LEFT JOIN). */
  id: string | null;
  occurred_epoch: string | null;
  outcome: 'success' | 'denied' | null;
  target_type: string | null;
  action: string | null;
}

/**
 * The tamper-evident chain over the audit log (Module 12; RECONCILIATION A.1). `audit_log` is NEVER touched here (no trigger, no column,
 * no update): a SERVICE links every audit row into its own table `audit_chain`, and a CHECK reads the whole chain back and compares it
 * with what the log holds now.
 *
 *   chainPending  every 60 seconds and before the nightly check. Takes the transaction-level advisory lock with
 *                 `pg_try_advisory_xact_lock` (a second run at the same moment skips instead of waiting or forking the chain), reads
 *                 the rows that are not chained yet in a fixed order (`occurred_at`, then `id`), computes `seq = head + 1`,
 *                 `prev_hash` and `hash` with the pure rules, and inserts them: batches of up to 5,000 rows, one short transaction each.
 *                 Safe to repeat (a chained row is never chained again), never reads a row twice.
 *   verify        the nightly check. Streams the chain in batches of 5,000 entries joined with the current audit rows, applies the pure
 *                 rules (`ChainWalker`: the streaming form of `verifyChain`; every entry is checked, also after a break), compares the
 *                 chain with the outside anchors (the head of the last check that passed, and every copy the registered sources hold:
 *                 see `addOutsideAnchorSource`; the backup module gives the head of the newest successful `backup_runs` row and the
 *                 heads in the backup manifests), stores one `audit_integrity_checks` row with the verdict AND the head it saw (the
 *                 anchor of the next check), emits `audit.integrity.checked` (numbers only) and, when the break is new or has changed
 *                 (first or newest broken number, reason or count), writes the audit row `audit.integrity.failed`. The newest broken
 *                 number and the count are kept in that row (the check row has no column for them) and read back from the newest one.
 *
 * The ORDER of the chain is the order the rows were linked (`seq`), never `occurred_at`: a long transaction commits an old timestamp
 * late, so a row with an older time can legitimately get a higher number.
 *
 * What the chain proves, and what it cannot:
 *   - found: a linked row changed, removed, reordered or cut off AFTER it was linked;
 *   - found only through a copy of the head: rows cut off the end, and a chain re-computed from a changed row (the head is not keyed).
 *     The head of the last check that passed and the `backup_runs` row live in the same database; the copies outside it are the head in
 *     each backup manifest (read by this check through the backup target) and the one in the Owner's daily email (compared by hand);
 *   - not covered: a row removed or changed in the short time before it is linked, and a false row somebody INSERTS (it is linked like
 *     any other row). Linked rows are also protected by the insert-only triggers and the foreign key from the chain to the log.
 */
@Injectable()
export class AuditChainService {
  private readonly logger = new Logger('AuditChain');
  /** Holders of outside copies of the head, compared by every check (the backup module registers one in `onModuleInit`). */
  private readonly anchorSources: OutsideAnchorSource[] = [];

  constructor(
    private readonly prisma: PrismaService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  /** Registers a holder of outside copies of the head. A registry, not an import, so this module depends on nothing that uses it. */
  addOutsideAnchorSource(source: OutsideAnchorSource): void {
    if (this.anchorSources.some((s) => s.name === source.name)) throw new Error(`Audit anchor source "${source.name}" is registered twice`);
    this.anchorSources.push(source);
  }

  // ------------------------------------------------------------------------------------------------------------ chaining

  /**
   * Links every audit row that is not in the chain yet, `batchSize` rows (at most 5,000) per transaction, until none is left.
   * `recentOnly` is for the one-minute run: it looks only at rows written within two days before the newest chained row, which keeps
   * the query short on a log with millions of rows; the nightly run and every direct call look at ALL rows, so a row written with an
   * old time stamp can never stay out of the chain for more than a day.
   */
  async chainPending(batchSize: number = AUDIT_CHAIN_BATCH_MAX, options: { recentOnly?: boolean } = {}): Promise<ChainPendingResult> {
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > AUDIT_CHAIN_BATCH_MAX) {
      throw new RangeError(`The chain batch size is a whole number from 1 to ${AUDIT_CHAIN_BATCH_MAX}`);
    }
    const result: ChainPendingResult = { chained: 0, batches: 0, skipped: false };
    for (;;) {
      const step = await this.chainOneBatch(batchSize, options.recentOnly === true);
      if (step.skipped) {
        result.skipped = true;
        break;
      }
      if (step.count > 0) {
        result.chained += step.count;
        result.batches += 1;
      }
      if (step.count < batchSize) break;
    }
    return result;
  }

  private chainOneBatch(batchSize: number, recentOnly: boolean): Promise<{ skipped: boolean; count: number }> {
    return this.prisma.$transaction(
      async (tx) => {
        // The lock lasts to the end of THIS transaction, so the head read below cannot change under us. Not taken: somebody else is
        // chaining right now; do nothing (never wait: a waiting run would only repeat the same work a moment later).
        const [lock] = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(${AUDIT_CHAIN_LOCK_KEY}::bigint) AS locked`;
        if (!lock?.locked) return { skipped: true, count: 0 };

        const [head] = await tx.$queryRaw<Array<{ seq: number; hash: string }>>`SELECT seq, hash FROM audit_chain ORDER BY seq DESC LIMIT 1`;
        const window = recentOnly ? recentWindow() : Prisma.empty;
        const rows = await tx.$queryRaw<AuditLogSqlRow[]>`
          SELECT ${AUDIT_LOG_COLUMNS}
          FROM audit_log l
          WHERE NOT EXISTS (SELECT 1 FROM audit_chain c WHERE c.audit_id = l.id) ${window}
          ORDER BY l.occurred_at, l.id
          LIMIT ${batchSize}::int`;
        if (rows.length === 0) return { skipped: false, count: 0 };

        const entries = extendChain(head ? { seq: head.seq, hash: head.hash } : null, rows.map(auditFieldsOf));
        await tx.auditChainRow.createMany({ data: entries.map((e) => ({ seq: e.seq, auditId: e.auditId, prevHash: e.prevHash, hash: e.hash })) });
        return { skipped: false, count: entries.length };
      },
      { maxWait: 10_000, timeout: 120_000 },
    );
  }

  /**
   * The newest chain entry: the head. This is the anchor that is kept OUTSIDE the database (each backup manifest, the Owner's daily
   * email). Both values are null while nothing is chained. Does not chain anything first: call `chainPending` before to include the
   * newest rows.
   */
  async currentHead(db: Db = this.prisma): Promise<{ headSeq: number | null; headHash: string | null }> {
    const [row] = await db.$queryRaw<Array<{ seq: number; hash: string }>>`SELECT seq, hash FROM audit_chain ORDER BY seq DESC LIMIT 1`;
    return row ? { headSeq: row.seq, headHash: row.hash } : { headSeq: null, headHash: null };
  }

  /** Links everything that is pending, then returns the head (what a backup manifest records). */
  async chainAndHead(): Promise<{ headSeq: number | null; headHash: string | null }> {
    await this.chainPending();
    return this.currentHead();
  }

  /** What `AUDIT_ANCHOR_PROVIDER` gives (the backup manifest, the Owner's daily summary): `chainAndHead()` and the number of chained rows. */
  async anchorHead(): Promise<AuditAnchor> {
    const head = await this.chainAndHead();
    const [row] = await this.prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM audit_chain`;
    return { ...head, rows: row?.n ?? 0 };
  }

  // ------------------------------------------------------------------------------------------------------------ checking

  /**
   * Recomputes the whole chain from the audit rows, compares it with the outside anchors, stores the check and tells the rest of the
   * system. Never changes the log or the chain. Call `chainPending` first (the nightly job does) so the newest rows are in the check.
   */
  async verify(source: CheckSource = 'job', options: VerifyOptions = {}): Promise<AuditCheckResult> {
    const db = options.db ?? this.prisma;
    const size = options.batchSize ?? AUDIT_CHAIN_BATCH_MAX;
    if (!Number.isInteger(size) || size < 1 || size > AUDIT_CHAIN_BATCH_MAX) throw new RangeError(`The check batch size is a whole number from 1 to ${AUDIT_CHAIN_BATCH_MAX}`);
    const started = Date.now();

    // The anchors are read BEFORE the walk (the chain only grows, so every copy read here is covered by the walk): the head of the
    // newest check that passed, every copy of the registered sources (the backups) and the one given by the caller, if any.
    const lastGood = await db.auditIntegrityCheck.findFirst({
      where: { ok: true, headSeq: { not: null } },
      orderBy: [{ headSeq: 'desc' }, { checkedAt: 'desc' }],
      select: { headSeq: true, headHash: true },
    });
    const outside = await this.outsideAnchors(db);
    const anchors = anchorsFor(lastGood, options.backupAnchor ? [options.backupAnchor, ...outside] : outside);
    const previous = await this.latestCheck(db);

    const walker = new ChainWalker(anchors);
    let after = 0;
    for (;;) {
      const rows = await db.$queryRaw<ChainSqlRow[]>`
        SELECT c.seq AS chain_seq, c.audit_id AS chain_audit_id, c.prev_hash AS chain_prev_hash, c.hash AS chain_hash, ${AUDIT_LOG_COLUMNS}
        FROM audit_chain c
        LEFT JOIN audit_log l ON l.id = c.audit_id
        WHERE c.seq > ${after}::int
        ORDER BY c.seq
        LIMIT ${size}::int`;
      if (rows.length === 0) break;
      for (const r of rows) walker.push(entryOf(r), r.id === null ? null : auditFieldsOf(r as unknown as AuditLogSqlRow));
      after = rows[rows.length - 1].chain_seq;
      if (rows.length < size) break;
    }
    const verdict = walker.finish();
    const anchor = recordedAnchor(anchors, verdict.failedAnchor);
    const durationMs = Date.now() - started;
    const previousExtent = previous && !previous.ok ? await this.breakExtent(db, previous) : null;
    const writeFailureRow = shouldWriteFailureRow(verdict, previous ? { ok: previous.ok, brokenAtSeq: previous.brokenAtSeq, reason: previous.reason, extent: previousExtent } : null);

    const id = await this.inTransaction(db, async (tx) => {
      const stored = await tx.auditIntegrityCheck.create({
        data: {
          checkedAt: new Date(),
          source,
          ok: verdict.ok,
          rowsChecked: verdict.rows,
          headSeq: verdict.headSeq,
          headHash: verdict.headHash,
          brokenAtSeq: verdict.ok ? null : verdict.brokenAtSeq,
          reason: verdict.ok ? null : verdict.reason,
          anchorSeq: anchor?.headSeq ?? null,
          anchorHash: anchor?.headHash ?? null,
          anchorSource: anchor?.source ?? null,
          durationMs,
        },
        select: { id: true },
      });
      // Only for a NEW or CHANGED break: the row is chained by the next run and checked by the next check; an unchanged break does not add a row a night.
      if (writeFailureRow) {
        await this.audit.record(
          {
            actorId: null,
            action: 'audit.integrity.failed',
            targetType: 'audit_chain',
            targetId: String(verdict.brokenAtSeq),
            reason: verdict.reason,
            details: failureRowDetails(verdict, source),
          },
          tx,
        );
      }
      await this.outbox.emit({ type: 'audit.integrity.checked', actor: 'system', payload: integrityEventPayload(verdict) }, tx);
      return stored.id;
    });

    if (!verdict.ok) {
      this.logger.error(`The audit log check FAILED at row ${verdict.brokenAtSeq}: ${verdict.reason} (${verdict.brokenRows} broken, the newest at row ${verdict.newestBrokenAtSeq})`);
    }
    return {
      id,
      ok: verdict.ok,
      rows: verdict.rows,
      headSeq: verdict.headSeq,
      headHash: verdict.headHash,
      brokenAtSeq: verdict.ok ? null : verdict.brokenAtSeq,
      reason: verdict.ok ? null : verdict.reason,
      newestBrokenAtSeq: verdict.newestBrokenAtSeq,
      brokenRows: verdict.brokenRows,
      anchor,
      durationMs,
      failureRowWritten: writeFailureRow,
    };
  }

  /** The newest check row (any result), or null before the first check. */
  async latestCheck(db: Db = this.prisma): Promise<(CheckRowFacts & { id: string; source: string }) | null> {
    const row = await db.auditIntegrityCheck.findFirst({
      orderBy: [{ checkedAt: 'desc' }, { headSeq: 'desc' }],
      select: { id: true, source: true, checkedAt: true, ok: true, rowsChecked: true, headSeq: true, headHash: true, brokenAtSeq: true, reason: true },
    });
    return row;
  }

  /** The answer of `GET /audit/integrity`. */
  async status(db: Db = this.prisma) {
    const latest = await this.latestCheck(db);
    const extent = latest && !latest.ok ? await this.breakExtent(db, latest) : null;
    return integrityView(latest, { now: new Date(), waitingRows: await this.waitingRows(db), extent });
  }

  /**
   * Audit rows that are not linked into the chain yet. It looks where the one-minute run looks (`recentWindow`), so it stays quick on a
   * log with millions of rows; the count keeps growing when the chaining has stopped. (A row dated further back is linked by the
   * nightly run.)
   */
  async waitingRows(db: Db = this.prisma): Promise<number> {
    const [row] = await db.$queryRaw<Array<{ n: number }>>`
      SELECT count(*)::int AS n FROM audit_log l
      WHERE NOT EXISTS (SELECT 1 FROM audit_chain c WHERE c.audit_id = l.id) ${recentWindow()}`;
    return row?.n ?? 0;
  }

  /**
   * The newest broken number and the count of a failed check, read from the newest `audit.integrity.failed` row. The details are read
   * as text (like every audit row here), so no value somebody put there can stop the check.
   */
  private async breakExtent(db: Db, check: Pick<CheckRowFacts, 'brokenAtSeq' | 'reason'>): Promise<BreakExtent | null> {
    const [row] = await db.$queryRaw<Array<{ details: string | null }>>`
      SELECT details::text AS details FROM audit_log
      WHERE action = 'audit.integrity.failed' AND target_type = 'audit_chain' AND actor_id IS NULL
      ORDER BY occurred_at DESC, id DESC
      LIMIT 1`;
    return row ? extentFromFailureRow(displayDetails(row.details), check) : null;
  }

  /** Every copy of the head the registered sources hold. A source that fails is logged and left out: the check still runs. */
  private async outsideAnchors(db: Db): Promise<ChainAnchor[]> {
    const all: ChainAnchor[] = [];
    for (const source of this.anchorSources) {
      try {
        all.push(...(await source.outsideAnchors(db)));
      } catch (error) {
        this.logger.warn(`The copies of the audit log head held by "${source.name}" could not be read (${(error as Error).name}): this check goes on without them`);
      }
    }
    return all;
  }

  private inTransaction<T>(db: Db, fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    const maybe = db as Partial<PrismaService>;
    return typeof maybe.$transaction === 'function' ? (db as PrismaService).$transaction(fn, { maxWait: 10_000, timeout: 30_000 }) : fn(db as Prisma.TransactionClient);
  }
}

function entryOf(r: ChainSqlRow): ChainEntry {
  return { seq: r.chain_seq, auditId: r.chain_audit_id, prevHash: r.chain_prev_hash, hash: r.chain_hash };
}
