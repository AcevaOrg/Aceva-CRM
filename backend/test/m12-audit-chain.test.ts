import { createHash } from 'node:crypto';
import { outboxEventSchema } from '@aceva/contracts';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/config/env';
import { ENV } from '../src/config/config.module';
import { AuditChainJobs } from '../src/audit/audit-chain.jobs';
import { AuditChainService } from '../src/audit/audit-chain.service';
import { AuditQueryService } from '../src/audit/audit-query.service';
import { AUDIT_LOG_COLUMNS, auditFieldsOf, type AuditLogSqlRow } from '../src/audit/audit-sql';
import { canonicalAuditText, extendChain, GENESIS_HASH, type ChainAnchor } from '../src/audit/rules/audit-chain';
import { AUDIT_CHAIN_LOCK_KEY, auditChainCheckDaysToEnsure, auditChainCheckRunAt } from '../src/audit/rules/audit-schedule';
import { JobRunner } from '../src/jobs/job-runner.service';
import type { Prisma, PrismaClient } from '../src/generated/prisma/client';
import { utcPoolConfig } from '../src/prisma/connection';
import { createTestApp, type TestApp } from './helpers/app';
import { testDatabaseUrl } from './helpers/env';
import { createTestPrisma, inRolledBackTransaction } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 12, the audit chain service (RECONCILIATION A.1): separate tables, a service that links the rows, a check that reads the whole
 * chain back. What this file proves:
 *   - chaining: a backlog is linked in batches in the order (occurred_at, id) with explicit seq, prev_hash and hash; repeating it does
 *     nothing; two runs at once never fork the chain; a run that finds the lock taken skips; audit_log is never touched;
 *   - the check: a clean chain is ok; EVERY kind of tampering is found with the right reason and the right row, and each tamper test is
 *     done as the database owner inside a transaction that is rolled back (DDL is transactional in PostgreSQL, so the insert-only
 *     triggers come back by themselves);
 *   - the event `audit.integrity.checked` carries numbers only; a new break writes one audit row `audit.integrity.failed`, not one per night;
 *   - the jobs `audit.chain` and `audit.chain_check` run on the one JobRunner and are not armed when background work is off.
 */
let t: TestApp;
let prisma: PrismaClient;
let chain: AuditChainService;
let jobs: AuditChainJobs;
let runner: JobRunner;
let director: string;
let cto: string;

type Tx = Prisma.TransactionClient;

const H = (c: string) => c.repeat(64);
const HASH = /^[0-9a-f]{64}$/;
const UUID_IN_TEXT = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const DAY = 86_400_000;

// ----------------------------------------------------------------------------------------------------------------------- helpers

/** `n` audit rows with every kind of value the hash covers (nulls, quotes, pipes, unicode, equal times, nested details). */
function fixtureRows(n: number, firstTime: number, action = 'test.fixture'): Prisma.AuditLogCreateManyInput[] {
  return Array.from({ length: n }, (_, i) => ({
    occurredAt: new Date(firstTime + Math.floor(i / 2) * 1000), // pairs share a time, so the id decides their order
    actorId: i % 3 === 0 ? null : i % 2 === 0 ? director : cto,
    action: `${action}.${i % 4 === 0 ? 'created' : 'updated'}`,
    targetType: i % 2 === 0 ? 'journal_entry' : 'employee',
    targetId: i % 5 === 0 ? null : `T-${i}`,
    outcome: i % 7 === 0 ? ('denied' as const) : ('success' as const),
    reason: i % 4 === 1 ? `pipe | quote " ünïcode ✓ emoji 😀 line ${i}` : i % 4 === 2 ? '' : null,
    details: i % 5 === 1 ? undefined : { before: { level: i }, after: { level: i + 1, tags: ['a', 'b|c'], note: null } },
    ip: i % 2 === 0 ? '192.0.2.7' : null,
    userAgent: i % 3 === 1 ? 'Mozilla/5.0 (test)' : null,
    requestId: i % 6 === 0 ? `req-${i}` : null,
  }));
}

const chainRows = () => prisma.auditChainRow.findMany({ orderBy: { seq: 'asc' } });
const unchainedCount = async (): Promise<number> => Number((await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM audit_log l WHERE NOT EXISTS (SELECT 1 FROM audit_chain c WHERE c.audit_id = l.id)`)[0].n);
/** A fingerprint of every audit_log row: proves the chain service never touches the log. */
const logFingerprint = async () => (await prisma.$queryRaw<Array<{ n: bigint; h: string }>>`SELECT count(*) AS n, md5(string_agg(t::text, '' ORDER BY t.id)) AS h FROM audit_log t`)[0];

async function disableTriggers(tx: Tx): Promise<void> {
  await tx.$executeRawUnsafe('ALTER TABLE audit_log DISABLE TRIGGER audit_log_insert_only');
  await tx.$executeRawUnsafe('ALTER TABLE audit_chain DISABLE TRIGGER audit_chain_insert_only');
}

/**
 * Tamper with the database as its OWNER inside a transaction that is rolled back (the insert-only triggers are switched off inside it;
 * DDL is transactional, so they are back as soon as it ends), then run the real check inside the same transaction.
 */
async function tampered(change: (tx: Tx) => Promise<void>, options: { backupAnchor?: ChainAnchor | null; twice?: boolean } = {}) {
  return inRolledBackTransaction(prisma, async (tx) => {
    await disableTriggers(tx);
    await change(tx);
    const first = await chain.verify('manual', { db: tx, backupAnchor: options.backupAnchor });
    const second = options.twice ? await chain.verify('manual', { db: tx, backupAnchor: options.backupAnchor }) : null;
    const checks = await tx.auditIntegrityCheck.findMany({ orderBy: [{ checkedAt: 'asc' }] });
    const events = await tx.outboxEvent.findMany({ where: { type: 'audit.integrity.checked' }, orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }] });
    const failureRows = await tx.auditLog.findMany({ where: { action: 'audit.integrity.failed' }, orderBy: { occurredAt: 'asc' } });
    return { first, second, checks, events, failureRows };
  });
}

const reasonAndPlace = (r: { ok: boolean; reason: string | null; brokenAtSeq: number | null }) => ({ ok: r.ok, reason: r.reason, brokenAtSeq: r.brokenAtSeq });

beforeAll(async () => {
  t = await createTestApp();
  prisma = createTestPrisma();
  chain = t.app.get(AuditChainService);
  jobs = t.app.get(AuditChainJobs);
  runner = t.app.get(JobRunner);
  director = (await prisma.employee.findUniqueOrThrow({ where: { empId: 'ACV-0003' }, select: { id: true } })).id;
  cto = (await prisma.employee.findUniqueOrThrow({ where: { empId: 'ACV-0004' }, select: { id: true } })).id;
}, 180000);

afterAll(async () => {
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ------------------------------------------------------------------------------------------------------------- not armed, first

describe('background work is off in tests (OUTBOX_DISPATCH_INTERVAL_MS=0)', () => {
  it('the jobs are registered on the ONE job runner but nothing is scheduled and no timer runs', async () => {
    expect(await prisma.scheduledJob.count({ where: { type: { in: ['audit.chain', 'audit.chain_check'] } } })).toBe(0);
    const timers = jobs as unknown as { chainTimer: unknown; checkTimer: unknown };
    expect(timers.chainTimer).toBeNull();
    expect(timers.checkTimer).toBeNull();
    const handlers = (runner as unknown as { handlers: Map<string, unknown> }).handlers;
    expect(handlers.has('audit.chain')).toBe(true);
    expect(handlers.has('audit.chain_check')).toBe(true);
    expect(t.app.get(JobRunner)).toBe(runner); // there is no second runner
  });

  it('with background work ON the timers are armed at start-up and the jobs are scheduled; destroying the module stops them', async () => {
    const env = t.app.get<Env>(ENV);
    const fake = { register: vi.fn(), schedule: vi.fn(async () => undefined), scheduleOnce: vi.fn(async () => true) };
    const armed = new AuditChainJobs(chain, fake as unknown as JobRunner, t.clock, { ...env, OUTBOX_DISPATCH_INTERVAL_MS: 5000 });
    armed.onModuleInit();
    expect(fake.register.mock.calls.map((c) => c[0]).sort()).toEqual(['audit.chain', 'audit.chain_check']);
    armed.onApplicationBootstrap();
    await vi.waitFor(() => expect(fake.schedule).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(fake.scheduleOnce).toHaveBeenCalledTimes(2)); // today and tomorrow
    const rolling = fake.schedule.mock.calls[0] as unknown as [string, string, Date, Record<string, unknown>, null];
    expect(rolling.slice(0, 2)).toEqual(['audit.chain', 'audit.chain:rolling']);
    const timers = armed as unknown as { chainTimer: unknown; checkTimer: unknown };
    expect(timers.chainTimer).not.toBeNull();
    expect(timers.checkTimer).not.toBeNull();
    armed.onModuleDestroy();

    const off = new AuditChainJobs(chain, fake as unknown as JobRunner, t.clock, { ...env, OUTBOX_DISPATCH_INTERVAL_MS: 0 });
    fake.schedule.mockClear();
    fake.scheduleOnce.mockClear();
    off.onApplicationBootstrap();
    expect((off as unknown as { chainTimer: unknown }).chainTimer).toBeNull();
    expect(fake.schedule).not.toHaveBeenCalled();
    expect(fake.scheduleOnce).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------------------------------- chaining

describe('chainPending', () => {
  const BASE = Date.UTC(2026, 9, 1, 8, 0, 0); // 1 Oct 2026 08:00 UTC
  let backlog = 0;

  it('links a backlog in batches, in the order (occurred_at, id), with explicit seq 1..N, prev_hash and hash', async () => {
    await prisma.auditLog.createMany({ data: fixtureRows(37, BASE) });
    backlog = await prisma.auditLog.count();
    expect(backlog).toBeGreaterThanOrEqual(37);
    expect(await prisma.auditChainRow.count()).toBe(0);
    const expectedOrder = (await prisma.$queryRaw<Array<{ id: string }>>`SELECT id FROM audit_log ORDER BY occurred_at, id`).map((r) => r.id);

    const result = await chain.chainPending(10);
    expect(result).toEqual({ chained: backlog, batches: Math.ceil(backlog / 10), skipped: false });

    const rows = await chainRows();
    expect(rows).toHaveLength(backlog);
    expect(rows.map((r) => r.seq)).toEqual(Array.from({ length: backlog }, (_, i) => i + 1)); // no gap, no repeat
    expect(rows.map((r) => r.auditId)).toEqual(expectedOrder); // the fixed order
    expect(rows[0].prevHash).toBe(GENESIS_HASH);
    for (let i = 0; i < rows.length; i++) {
      expect(rows[i].hash).toMatch(HASH);
      if (i > 0) expect(rows[i].prevHash).toBe(rows[i - 1].hash);
    }
    expect(new Set(rows.map((r) => r.hash)).size).toBe(backlog);
    expect(await unchainedCount()).toBe(0);
  });

  it('every stored hash equals sha256(prev_hash + the canonical text) of the row read back another way (Prisma), so nothing is lost on the way', async () => {
    const rows = await chainRows();
    const sample = [0, 1, 2, 3, 4, 5, 9, 10, 11, 20, rows.length - 1];
    for (const i of sample) {
      const entry = rows[i];
      const log = await prisma.auditLog.findUniqueOrThrow({ where: { id: entry.auditId } });
      const text = canonicalAuditText({
        id: log.id,
        occurredAt: log.occurredAt,
        actorId: log.actorId,
        action: log.action,
        targetType: log.targetType,
        targetId: log.targetId,
        outcome: log.outcome,
        reason: log.reason,
        details: log.details,
        ip: log.ip,
        userAgent: log.userAgent,
        requestId: log.requestId,
      });
      expect(createHash('sha256').update(entry.prevHash + text, 'utf8').digest('hex'), `seq ${entry.seq}`).toBe(entry.hash);
    }
  });

  it('never touches audit_log: the same rows, byte for byte, before and after (and a repeat is a no-op)', async () => {
    const before = await logFingerprint();
    const hashes = (await chainRows()).map((r) => r.hash);
    expect(await chain.chainPending()).toEqual({ chained: 0, batches: 0, skipped: false });
    expect(await chain.chainPending(1)).toEqual({ chained: 0, batches: 0, skipped: false });
    expect(await logFingerprint()).toEqual(before);
    expect((await chainRows()).map((r) => r.hash)).toEqual(hashes);
  });

  it('new rows continue from the head, and only they are linked', async () => {
    const head = (await chainRows()).at(-1)!;
    await prisma.auditLog.createMany({ data: fixtureRows(3, BASE + 10 * DAY, 'test.later') });
    const before = await logFingerprint();
    expect(await chain.chainPending(2)).toEqual({ chained: 3, batches: 2, skipped: false });
    const rows = await chainRows();
    expect(rows).toHaveLength(Number(before.n));
    expect(rows[head.seq].seq).toBe(head.seq + 1);
    expect(rows[head.seq].prevHash).toBe(head.hash);
    expect((await chain.currentHead()).headSeq).toBe(head.seq + 3);
  });

  it('a row with an OLDER time than the head gets the next number: the order of the chain is seq, never the time', async () => {
    const head = (await chainRows()).at(-1)!;
    await prisma.auditLog.create({ data: { occurredAt: new Date(BASE - 40 * DAY), action: 'test.backdated.created', targetType: 'thing', targetId: 'OLD-1' } });
    expect(await chain.chainPending()).toMatchObject({ chained: 1 });
    const added = await prisma.auditChainRow.findUniqueOrThrow({ where: { seq: head.seq + 1 } });
    expect(added.prevHash).toBe(head.hash);
    const log = await prisma.auditLog.findUniqueOrThrow({ where: { id: added.auditId } });
    expect(log.action).toBe('test.backdated.created');
    // a chain with an old time in the middle is a good chain; this is the very first check, so there is no outside head to compare with yet
    expect(await chain.verify('manual')).toMatchObject({ ok: true, anchor: null });
    const stored = await prisma.auditIntegrityCheck.findFirstOrThrow({ orderBy: { checkedAt: 'asc' } });
    expect(stored).toMatchObject({ anchorSeq: null, anchorHash: null, anchorSource: null });
  });

  it('refuses a batch size outside 1 to 5,000', async () => {
    for (const bad of [0, -1, 5001, 1.5, Number.NaN]) await expect(chain.chainPending(bad)).rejects.toThrow(RangeError);
    await expect(chain.verify('manual', { batchSize: 0 })).rejects.toThrow(RangeError);
  });

  it('the one-minute run looks at recent rows only; the full run (nightly, and every direct call) finds an old one too', async () => {
    const old = await prisma.auditLog.create({ data: { occurredAt: new Date(Date.now() - 400 * DAY), action: 'test.ancient.created', targetType: 'thing', targetId: 'ANCIENT-1' } });
    const recent = await prisma.auditLog.create({ data: { action: 'test.recent.created', targetType: 'thing', targetId: 'RECENT-1' } });
    const fast = await jobs.runChain();
    expect(fast).toMatchObject({ chained: 1, skipped: false });
    expect(await prisma.auditChainRow.findUnique({ where: { auditId: recent.id } })).not.toBeNull();
    expect(await prisma.auditChainRow.findUnique({ where: { auditId: old.id } })).toBeNull(); // not yet
    expect(await chain.chainPending()).toMatchObject({ chained: 1 }); // the full run takes it
    expect(await prisma.auditChainRow.findUnique({ where: { auditId: old.id } })).not.toBeNull();
    expect(await unchainedCount()).toBe(0);
  });

  it('two or more runs at the same moment never fork the chain or link a row twice (Promise.all)', async () => {
    await prisma.auditLog.createMany({ data: fixtureRows(600, BASE + 20 * DAY, 'test.concurrent') });
    const before = await prisma.auditChainRow.count();
    const results = await Promise.all([chain.chainPending(50), chain.chainPending(50), chain.chainPending(40), chain.chainPending(60), chain.chainPending(25)]);
    expect(results.reduce((sum, r) => sum + r.chained, 0)).toBe(600);
    expect(await prisma.auditChainRow.count()).toBe(before + 600);
    expect(await unchainedCount()).toBe(0);
    const rows = await chainRows();
    expect(rows.map((r) => r.seq)).toEqual(Array.from({ length: rows.length }, (_, i) => i + 1));
    expect(new Set(rows.map((r) => r.auditId)).size).toBe(rows.length);
    for (let i = 1; i < rows.length; i++) expect(rows[i].prevHash, `seq ${rows[i].seq}`).toBe(rows[i - 1].hash);
    expect((await chain.verify('manual')).ok).toBe(true);
  });

  it('a run that finds the chain lock taken skips (links nothing, waits for nothing); once the lock is free it works', async () => {
    const holder = new Client(utcPoolConfig(testDatabaseUrl()));
    await holder.connect();
    try {
      await prisma.auditLog.createMany({ data: fixtureRows(3, BASE + 30 * DAY, 'test.locked') });
      await holder.query('BEGIN');
      await holder.query('SELECT pg_advisory_xact_lock($1::bigint)', [AUDIT_CHAIN_LOCK_KEY]);
      const before = await prisma.auditChainRow.count();
      const started = Date.now();
      expect(await chain.chainPending()).toEqual({ chained: 0, batches: 0, skipped: true });
      expect(await jobs.runChain()).toMatchObject({ chained: 0, skipped: true });
      expect(Date.now() - started).toBeLessThan(5000); // it did not wait for the holder
      expect(await prisma.auditChainRow.count()).toBe(before);
      expect(await unchainedCount()).toBe(3);
      await holder.query('COMMIT');
      expect(await chain.chainPending()).toEqual({ chained: 3, batches: 1, skipped: false });
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end();
    }
  });

  it('the database itself refuses an entry that is not the next number or does not continue from the head (even by hand)', async () => {
    const head = (await chainRows()).at(-1)!;
    const fresh = await prisma.auditLog.create({ data: { action: 'test.guard.created', targetType: 'thing', targetId: 'G-1' } });
    await expect(
      prisma.$executeRawUnsafe(`INSERT INTO audit_chain (seq, audit_id, prev_hash, hash) VALUES ($1::int, $2::uuid, $3, $4)`, head.seq + 2, fresh.id, head.hash, H('f')),
    ).rejects.toThrow(/chain_out_of_order/);
    await expect(
      prisma.$executeRawUnsafe(`INSERT INTO audit_chain (seq, audit_id, prev_hash, hash) VALUES ($1::int, $2::uuid, $3, $4)`, head.seq + 1, fresh.id, H('e'), H('f')),
    ).rejects.toThrow(/chain_link_broken/);
    expect(await prisma.auditChainRow.count({ where: { auditId: fresh.id } })).toBe(0);
    expect(await chain.chainPending()).toMatchObject({ chained: 1 });
  });

  it('refuses to be changed by hand without switching a trigger off: no update, no delete, no truncate on the log or the chain', async () => {
    const head = (await chainRows()).at(-1)!;
    await expect(prisma.$executeRawUnsafe(`UPDATE audit_log SET reason = 'x' WHERE id = $1::uuid`, head.auditId)).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(`DELETE FROM audit_log WHERE id = $1::uuid`, head.auditId)).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(`UPDATE audit_chain SET hash = $1 WHERE seq = $2::int`, H('0'), head.seq)).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(`DELETE FROM audit_chain WHERE seq = $1::int`, head.seq)).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe('TRUNCATE audit_chain')).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe('TRUNCATE audit_integrity_checks')).rejects.toThrow();
  });
});

// -------------------------------------------------------------------------------------------------------------- a clean check

describe('verify on a clean chain', () => {
  it('is ok, reads every entry and stores the check with its head', async () => {
    await chain.chainPending();
    const total = await prisma.auditChainRow.count();
    const head = (await chainRows()).at(-1)!;
    const first = await chain.verify('job');
    expect(first).toMatchObject({ ok: true, rows: total, headSeq: head.seq, headHash: head.hash, brokenAtSeq: null, reason: null, failureRowWritten: false });
    const stored = await prisma.auditIntegrityCheck.findUniqueOrThrow({ where: { id: first.id } });
    expect(stored).toMatchObject({ source: 'job', ok: true, rowsChecked: total, headSeq: head.seq, headHash: head.hash, brokenAtSeq: null, reason: null });
    expect(stored.anchorSource).toBe('previous_check'); // an earlier check passed (the one of the previous describe)
    expect(stored.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('the next check compares with the head the previous passed check saw (anchor source previous_check), in small batches too', async () => {
    const prev = await prisma.auditIntegrityCheck.findFirstOrThrow({ where: { ok: true }, orderBy: { checkedAt: 'desc' } });
    await prisma.auditLog.createMany({ data: fixtureRows(5, Date.UTC(2026, 9, 5), 'test.after') });
    await chain.chainPending();
    const second = await chain.verify('manual', { batchSize: 7 }); // many small batches give the same answer
    expect(second).toMatchObject({ ok: true, anchor: { headSeq: prev.headSeq, headHash: prev.headHash, source: 'previous_check' } });
    expect(second.rows).toBe(await prisma.auditChainRow.count());
    const stored = await prisma.auditIntegrityCheck.findUniqueOrThrow({ where: { id: second.id } });
    expect(stored).toMatchObject({ source: 'manual', anchorSeq: prev.headSeq, anchorHash: prev.headHash, anchorSource: 'previous_check' });
    expect(await chain.verify('manual', { batchSize: 5000 })).toMatchObject({ ok: true, rows: second.rows, headHash: second.headHash });
  });

  it('writes no audit row and changes nothing in the log or the chain', async () => {
    const before = await logFingerprint();
    const hashes = (await chainRows()).map((r) => r.hash);
    await chain.verify('manual');
    expect(await logFingerprint()).toEqual(before);
    expect((await chainRows()).map((r) => r.hash)).toEqual(hashes);
    expect(await prisma.auditLog.count({ where: { action: 'audit.integrity.failed' } })).toBe(0);
  });

  it('emits audit.integrity.checked for every check: numbers only, valid for the contract, no hash, no Emp-ID, no id', async () => {
    const events = await prisma.outboxEvent.findMany({ where: { type: 'audit.integrity.checked' }, orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }] });
    const checks = await prisma.auditIntegrityCheck.count();
    expect(events).toHaveLength(checks);
    const last = events.at(-1)!;
    const head = (await chainRows()).at(-1)!;
    expect(last.payload).toEqual({ ok: true, rows: head.seq, headSeq: head.seq, brokenAtSeq: null, reason: null });
    expect(last.actor).toBe('system');
    for (const e of events) {
      expect(() => outboxEventSchema.parse({ id: e.id, type: e.type, version: e.version, occurredAt: e.occurredAt.toISOString(), actor: e.actor, payload: e.payload })).not.toThrow();
      const text = JSON.stringify(e.payload);
      expect(text).not.toMatch(HASH);
      expect(text).not.toMatch(UUID_IN_TEXT);
      expect(text).not.toMatch(/ACV-\d/);
    }
  });

  it('the status is ok with the head of the newest check', async () => {
    const view = await chain.status();
    const head = (await chainRows()).at(-1)!;
    expect(view).toMatchObject({ status: 'ok', ok: true, rows: head.seq, headSeq: head.seq, headHash: head.hash });
  });
});

// ---------------------------------------------------------------------------------------------------------------- tampering

describe('tampering is found, with the right reason and the right row (each done in a transaction that is rolled back)', () => {
  let target: { id: string; seq: number };
  let headSeq: number;
  let headHash: string;

  beforeAll(async () => {
    // A row with a known value in every column, in the middle of the chain with rows after it.
    const row = await prisma.auditLog.create({
      data: {
        occurredAt: new Date(Date.UTC(2026, 9, 3, 12, 0, 0, 123)),
        actorId: director,
        action: 'finance.entry.approved',
        targetType: 'journal_entry',
        targetId: 'JE-2026-0001',
        outcome: 'success',
        reason: 'Looks right',
        details: { before: { status: 'pending' }, after: { status: 'posted' } },
        ip: '192.0.2.5',
        userAgent: 'Test-Agent/1.0',
        requestId: 'req-target',
      },
    });
    await prisma.auditLog.createMany({ data: fixtureRows(6, Date.UTC(2026, 9, 3, 13, 0, 0), 'test.after-target') });
    await chain.chainPending();
    // a clean, committed check: its head is the anchor of every test below
    const check = await chain.verify('job');
    expect(check.ok).toBe(true);
    const entry = await prisma.auditChainRow.findUniqueOrThrow({ where: { auditId: row.id } });
    target = { id: row.id, seq: entry.seq };
    headSeq = check.headSeq!;
    headHash = check.headHash!;
    expect(headSeq - target.seq).toBeGreaterThanOrEqual(3);
  }, 120000);

  const COLUMN_EDITS: Array<[string, string]> = [
    ['occurred_at (one millisecond)', `UPDATE audit_log SET occurred_at = occurred_at + interval '1 millisecond' WHERE id = $1::uuid`],
    ['actor_id (removed)', `UPDATE audit_log SET actor_id = NULL WHERE id = $1::uuid`],
    ['action', `UPDATE audit_log SET action = 'finance.entry.rejected' WHERE id = $1::uuid`],
    ['target_type', `UPDATE audit_log SET target_type = 'invoice' WHERE id = $1::uuid`],
    ['target_id', `UPDATE audit_log SET target_id = 'JE-2026-0002' WHERE id = $1::uuid`],
    ['outcome', `UPDATE audit_log SET outcome = 'denied' WHERE id = $1::uuid`],
    ['reason', `UPDATE audit_log SET reason = 'Looks wrong' WHERE id = $1::uuid`],
    ['reason (emptied)', `UPDATE audit_log SET reason = NULL WHERE id = $1::uuid`],
    ['details', `UPDATE audit_log SET details = '{"before":{"status":"pending"},"after":{"status":"void"}}'::jsonb WHERE id = $1::uuid`],
    ['details (removed)', `UPDATE audit_log SET details = NULL WHERE id = $1::uuid`],
    ['ip', `UPDATE audit_log SET ip = '203.0.113.9' WHERE id = $1::uuid`],
    ['user_agent', `UPDATE audit_log SET user_agent = 'Other/2.0' WHERE id = $1::uuid`],
    ['request_id', `UPDATE audit_log SET request_id = 'req-forged' WHERE id = $1::uuid`],
    ['id (the chain follows by cascade, the hash does not)', `UPDATE audit_log SET id = gen_random_uuid() WHERE id = $1::uuid`],
  ];

  it.each(COLUMN_EDITS)('a change to %s of one audit row is hash_mismatch at that row', async (_name, sql) => {
    const { first, checks, events, failureRows } = await tampered(async (tx) => {
      await tx.$executeRawUnsafe(sql, target.id);
    });
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'hash_mismatch', brokenAtSeq: target.seq });
    expect(first.rows).toBe(headSeq); // the whole chain was still read and counted
    expect(checks.at(-1)).toMatchObject({ ok: false, brokenAtSeq: target.seq, reason: 'hash_mismatch', rowsChecked: headSeq });
    // one changed row is exactly one broken row: the rows after it are checked against the stored hash and pass
    expect(first).toMatchObject({ newestBrokenAtSeq: target.seq, brokenRows: 1 });
    expect(events.at(-1)!.payload).toEqual({ ok: false, rows: headSeq, headSeq, brokenAtSeq: target.seq, reason: 'hash_mismatch', newestBrokenAtSeq: target.seq, brokenRows: 1 });
    expect(failureRows).toHaveLength(1);
  });

  it('deleting an audit row that is chained is refused by the database even with the insert-only trigger off (the foreign key)', async () => {
    await expect(
      inRolledBackTransaction(prisma, async (tx) => {
        await disableTriggers(tx);
        await tx.$executeRawUnsafe(`DELETE FROM audit_log WHERE id = $1::uuid`, target.id);
      }),
    ).rejects.toThrow(/foreign key|violates/i);
  });

  it('an audit row deleted in the middle (foreign key dropped too) is a gap at its entry', async () => {
    const { first } = await tampered(async (tx) => {
      await tx.$executeRawUnsafe('ALTER TABLE audit_chain DROP CONSTRAINT audit_chain_audit_id_fkey');
      await tx.$executeRawUnsafe(`DELETE FROM audit_log WHERE id = $1::uuid`, target.id);
    });
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'gap', brokenAtSeq: target.seq });
  });

  it('a chain entry deleted in the middle is a gap at the missing number', async () => {
    const { first, checks } = await tampered(async (tx) => {
      await tx.$executeRawUnsafe(`DELETE FROM audit_chain WHERE seq = $1::int`, target.seq);
    });
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'gap', brokenAtSeq: target.seq });
    expect(first.rows).toBe(headSeq - 1);
    expect(first).toMatchObject({ newestBrokenAtSeq: target.seq, brokenRows: 1 }); // the entry after the gap is judged by its own hash
    expect(checks.at(-1)).toMatchObject({ rowsChecked: headSeq - 1 });
  });

  it('the FIRST entry deleted is a gap at 1', async () => {
    const { first } = await tampered(async (tx) => {
      await tx.$executeRawUnsafe(`DELETE FROM audit_chain WHERE seq = 1`);
    });
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'gap', brokenAtSeq: 1 });
  });

  it('the newest entries deleted (truncation) are found by the anchor of the previous check: truncated, at the last entry left', async () => {
    const { first, checks } = await tampered(async (tx) => {
      await tx.$executeRawUnsafe(`DELETE FROM audit_chain WHERE seq > $1::int`, headSeq - 3);
    });
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'truncated', brokenAtSeq: headSeq - 3 });
    expect(first.anchor).toMatchObject({ headSeq, headHash, source: 'previous_check' });
    expect(checks.at(-1)).toMatchObject({ anchorSeq: headSeq, anchorHash: headHash, anchorSource: 'previous_check', headSeq: headSeq - 3 });
  });

  it('the newest audit rows deleted WITH their chain entries are found the same way', async () => {
    const { first } = await tampered(async (tx) => {
      // (a utility statement takes no bound parameter: the number is written into the text, it is a whole number from this test)
      await tx.$executeRawUnsafe(`CREATE TEMP TABLE cut ON COMMIT DROP AS SELECT audit_id FROM audit_chain WHERE seq > ${Number(headSeq - 2)}`);
      await tx.$executeRawUnsafe(`DELETE FROM audit_chain WHERE seq > $1::int`, headSeq - 2);
      await tx.$executeRawUnsafe(`DELETE FROM audit_log WHERE id IN (SELECT audit_id FROM cut)`);
    });
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'truncated', brokenAtSeq: headSeq - 2 });
  });

  it('truncation is invisible without an anchor (the very first check, or a database that was never checked); a backup manifest head gives one', async () => {
    const cut = async (tx: Tx) => {
      await tx.$executeRawUnsafe(`DELETE FROM audit_chain WHERE seq > $1::int`, headSeq - 3);
      // forget the committed checks inside this transaction, so there is no previous anchor (the table is insert-only: switch its guard off too)
      await tx.$executeRawUnsafe('ALTER TABLE audit_integrity_checks DISABLE TRIGGER audit_integrity_checks_insert_only');
      await tx.$executeRawUnsafe('DELETE FROM audit_integrity_checks');
    };
    const noAnchor = await tampered(cut);
    expect(noAnchor.first).toMatchObject({ ok: true, anchor: null, rows: headSeq - 3 }); // documented limit: nothing to compare with
    const withBackup = await tampered(cut, { backupAnchor: { headSeq, headHash } });
    expect(reasonAndPlace(withBackup.first)).toEqual({ ok: false, reason: 'truncated', brokenAtSeq: headSeq - 3 });
    expect(withBackup.first.anchor).toMatchObject({ source: 'backup', headSeq, headHash });
    expect(withBackup.checks.at(-1)).toMatchObject({ anchorSource: 'backup', anchorSeq: headSeq });
  });

  it('a chain entry whose hash was edited is hash_mismatch at that entry', async () => {
    const { first } = await tampered(async (tx) => {
      await tx.$executeRawUnsafe(`UPDATE audit_chain SET hash = $1 WHERE seq = $2::int`, H('9'), target.seq);
    });
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'hash_mismatch', brokenAtSeq: target.seq });
    expect(first).toMatchObject({ newestBrokenAtSeq: target.seq + 1, brokenRows: 2 }); // and the next entry no longer continues from it
  });

  it('a chain entry whose prev_hash was edited is prev_hash_mismatch at that entry', async () => {
    const { first } = await tampered(async (tx) => {
      await tx.$executeRawUnsafe(`UPDATE audit_chain SET prev_hash = $1 WHERE seq = $2::int`, H('9'), target.seq);
    });
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'prev_hash_mismatch', brokenAtSeq: target.seq });
  });

  it('a chain entry pointed at another audit row is hash_mismatch at that entry', async () => {
    const { first } = await tampered(async (tx) => {
      const [other] = await tx.$queryRaw<Array<{ id: string }>>`INSERT INTO audit_log (action, target_type, target_id) VALUES ('test.decoy.created', 'thing', 'D-1') RETURNING id`;
      await tx.$executeRawUnsafe(`UPDATE audit_chain SET audit_id = $1::uuid WHERE seq = $2::int`, other.id, target.seq);
    });
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'hash_mismatch', brokenAtSeq: target.seq });
  });

  it('a forged entry added at the end (a valid link, a made-up hash) is hash_mismatch at the new number', async () => {
    const { first } = await tampered(async (tx) => {
      const [forged] = await tx.$queryRaw<Array<{ id: string }>>`INSERT INTO audit_log (action, target_type, target_id) VALUES ('test.forged.created', 'thing', 'F-1') RETURNING id`;
      await tx.$executeRawUnsafe(`INSERT INTO audit_chain (seq, audit_id, prev_hash, hash) VALUES ($1::int, $2::uuid, $3, $4)`, headSeq + 1, forged.id, headHash, H('c'));
    });
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'hash_mismatch', brokenAtSeq: headSeq + 1 });
    expect(first.rows).toBe(headSeq + 1);
  });

  it('two entries swapped (reordered) are prev_hash_mismatch at the first of them', async () => {
    const { first } = await tampered(async (tx) => {
      await tx.$executeRawUnsafe(`UPDATE audit_chain SET seq = 999999 WHERE seq = $1::int`, target.seq);
      await tx.$executeRawUnsafe(`UPDATE audit_chain SET seq = $1::int WHERE seq = $2::int`, target.seq, target.seq + 1);
      await tx.$executeRawUnsafe(`UPDATE audit_chain SET seq = $1::int WHERE seq = 999999`, target.seq + 1);
    });
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'prev_hash_mismatch', brokenAtSeq: target.seq });
  });

  /** Changes the row of `target`, then re-computes every link from there to the end, so the chain is internally perfect. */
  async function rewriteFromTarget(tx: Tx): Promise<void> {
    await tx.$executeRawUnsafe(`UPDATE audit_log SET reason = 'rewritten history' WHERE id = $1::uuid`, target.id);
    const [before] = await tx.$queryRaw<Array<{ hash: string }>>`SELECT hash FROM audit_chain WHERE seq = ${target.seq - 1}::int`;
    const rows = await tx.$queryRaw<AuditLogSqlRow[]>`SELECT ${AUDIT_LOG_COLUMNS} FROM audit_chain c JOIN audit_log l ON l.id = c.audit_id WHERE c.seq >= ${target.seq}::int ORDER BY c.seq`;
    const entries = extendChain({ seq: target.seq - 1, hash: before.hash }, rows.map(auditFieldsOf));
    for (const e of entries) await tx.$executeRawUnsafe(`UPDATE audit_chain SET prev_hash = $1, hash = $2 WHERE seq = $3::int`, e.prevHash, e.hash, e.seq);
  }

  it('a chain REWRITTEN and re-hashed from a row is internally perfect and is found only by the anchor: anchor_mismatch at the anchored number', async () => {
    const { first, checks } = await tampered(rewriteFromTarget);
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'anchor_mismatch', brokenAtSeq: headSeq });
    expect(first.anchor).toMatchObject({ headSeq, headHash, source: 'previous_check' });
    expect(checks.at(-1)).toMatchObject({ anchorSource: 'previous_check', anchorSeq: headSeq });
    expect(first.headHash).not.toBe(headHash); // the head moved: that is what gave it away
  });

  it('the same rewrite is also found by the head kept in an older backup manifest; the smaller broken number of the two anchors wins', async () => {
    const older = await prisma.auditChainRow.findUniqueOrThrow({ where: { seq: target.seq + 1 } });
    const { first, checks } = await tampered(rewriteFromTarget, { backupAnchor: { headSeq: target.seq + 1, headHash: older.hash } });
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'anchor_mismatch', brokenAtSeq: target.seq + 1 }); // not the previous check's, which is at the head
    expect(first.anchor).toMatchObject({ source: 'backup', headSeq: target.seq + 1 });
    expect(checks.at(-1)).toMatchObject({ anchorSource: 'backup', anchorSeq: target.seq + 1 });
  });

  it('a break writes ONE audit row audit.integrity.failed (numbers only), the event, and the check row; the same unfixed break again writes no second row', async () => {
    const { first, second, checks, events, failureRows } = await tampered(
      async (tx) => {
        await tx.$executeRawUnsafe(`UPDATE audit_log SET reason = 'edited' WHERE id = $1::uuid`, target.id);
      },
      { twice: true },
    );
    expect(first).toMatchObject({ ok: false, failureRowWritten: true });
    expect(second).toMatchObject({ ok: false, reason: 'hash_mismatch', brokenAtSeq: target.seq, failureRowWritten: false });
    expect(checks.slice(-2).map((c) => c.ok)).toEqual([false, false]);
    const payload = { ok: false, rows: headSeq, headSeq, brokenAtSeq: target.seq, reason: 'hash_mismatch', newestBrokenAtSeq: target.seq, brokenRows: 1 };
    expect(events.slice(-2).map((e) => e.payload)).toEqual([payload, payload]);
    expect(failureRows).toHaveLength(1); // not one per check
    expect(failureRows[0]).toMatchObject({ actorId: null, targetType: 'audit_chain', targetId: String(target.seq), reason: 'hash_mismatch', outcome: 'success' });
    expect(failureRows[0].details).toEqual({ brokenAtSeq: target.seq, newestBrokenAtSeq: target.seq, brokenRows: 1, reason: 'hash_mismatch', rows: headSeq, headSeq, source: 'manual' });
    expect(JSON.stringify(failureRows[0])).not.toMatch(/Looks right|edited|JE-2026/); // no row content in it
  });

  it('a failed check does not replace the anchor that exposed it: the next check of a truncated chain fails again', async () => {
    const { first, second } = await tampered(
      async (tx) => {
        await tx.$executeRawUnsafe(`DELETE FROM audit_chain WHERE seq > $1::int`, headSeq - 3);
      },
      { twice: true },
    );
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'truncated', brokenAtSeq: headSeq - 3 });
    expect(reasonAndPlace(second!)).toEqual({ ok: false, reason: 'truncated', brokenAtSeq: headSeq - 3 });
    expect(second!.anchor).toMatchObject({ headSeq, headHash }); // still the committed good check
  });

  it('after all of it: the triggers are back on, no tampered check was stored, and the real chain is still clean', async () => {
    const head = (await chainRows()).at(-1)!;
    await expect(prisma.$executeRawUnsafe(`UPDATE audit_log SET reason = 'x' WHERE id = $1::uuid`, target.id)).rejects.toThrow();
    await expect(prisma.$executeRawUnsafe(`DELETE FROM audit_chain WHERE seq = $1::int`, head.seq)).rejects.toThrow();
    expect(await prisma.auditIntegrityCheck.count({ where: { ok: false } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'audit.integrity.failed' } })).toBe(0);
    expect(await chain.verify('manual')).toMatchObject({ ok: true, rows: head.seq });
  });
});

// --------------------------------------------------------------------------------------------------------------------- the jobs

describe('the jobs', () => {
  it('audit.chain: scheduling is one rolling row however often it is armed, and the job runner runs it', async () => {
    await jobs.ensureChainJob();
    await jobs.ensureChainJob();
    await jobs.ensureChainJob();
    const rows = await prisma.scheduledJob.findMany({ where: { type: 'audit.chain' } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ dedupeKey: 'audit.chain:rolling', status: 'pending' });

    const fresh = await prisma.auditLog.create({ data: { action: 'test.job.created', targetType: 'thing', targetId: 'J-1' } });
    expect(await runner.tick()).toBe(1);
    const done = await prisma.scheduledJob.findUniqueOrThrow({ where: { dedupeKey: 'audit.chain:rolling' } });
    expect(done.status).toBe('succeeded');
    expect(await prisma.auditChainRow.findUnique({ where: { auditId: fresh.id } })).not.toBeNull();

    await jobs.ensureChainJob(); // armed again for the next minute: the same row, pending
    const again = await prisma.scheduledJob.findMany({ where: { type: 'audit.chain' } });
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ id: rows[0].id, status: 'pending' });
    await runner.tick();
  });

  it('audit.chain_check: one job per Pakistan day (today and tomorrow), due at 01:45 Pakistan time, never made twice', async () => {
    const days = auditChainCheckDaysToEnsure(t.clock.now());
    expect(await jobs.ensureCheckJobs()).toBe(2);
    expect(await jobs.ensureCheckJobs()).toBe(0);
    const rows = await prisma.scheduledJob.findMany({ where: { type: 'audit.chain_check' }, orderBy: { runAt: 'asc' } });
    expect(rows.map((r) => r.dedupeKey)).toEqual(days.map((d) => `audit.chain_check:${d}`));
    expect(rows.map((r) => r.runAt.toISOString())).toEqual(days.map((d) => auditChainCheckRunAt(d).toISOString()));
    expect(rows.map((r) => r.payload)).toEqual(days.map((day) => ({ day })));
  });

  it("audit.chain_check run by the job runner: chains everything pending (also an old row), then verifies and stores a 'job' check", async () => {
    const old = await prisma.auditLog.create({ data: { occurredAt: new Date(Date.now() - 900 * DAY), action: 'test.nightly-old.created', targetType: 'thing', targetId: 'N-1' } });
    const recent = await prisma.auditLog.create({ data: { action: 'test.nightly-new.created', targetType: 'thing', targetId: 'N-2' } });
    const checksBefore = await prisma.auditIntegrityCheck.count();
    const due = await prisma.scheduledJob.findFirstOrThrow({ where: { type: 'audit.chain_check' }, orderBy: { runAt: 'asc' } });
    await prisma.scheduledJob.update({ where: { id: due.id }, data: { runAt: new Date(Date.now() - 1000) } }); // make it due
    expect(await runner.tick()).toBe(1);
    expect((await prisma.scheduledJob.findUniqueOrThrow({ where: { id: due.id } })).status).toBe('succeeded');
    expect(await prisma.auditChainRow.findUnique({ where: { auditId: old.id } })).not.toBeNull();
    expect(await prisma.auditChainRow.findUnique({ where: { auditId: recent.id } })).not.toBeNull();
    expect(await unchainedCount()).toBe(0);
    expect(await prisma.auditIntegrityCheck.count()).toBe(checksBefore + 1);
    const check = await prisma.auditIntegrityCheck.findFirstOrThrow({ orderBy: { checkedAt: 'desc' } });
    expect(check).toMatchObject({ source: 'job', ok: true, rowsChecked: await prisma.auditChainRow.count() });
  });

  it('the nightly handler called directly gives the check result', async () => {
    await prisma.auditLog.create({ data: { action: 'test.direct.created', targetType: 'thing', targetId: 'DIR-1' } });
    const result = await jobs.runNightlyCheck();
    expect(result).toMatchObject({ ok: true, reason: null });
    expect(await unchainedCount()).toBe(0);
    expect(result.rows).toBe(await prisma.auditChainRow.count());
  });

  it('a job that fails is retried by the runner and keeps its error (the handler does not swallow it)', async () => {
    const spy = vi.spyOn(chain, 'chainPending').mockRejectedValueOnce(new Error('database unavailable'));
    await expect(jobs.runChain()).rejects.toThrow('database unavailable');
    spy.mockRestore();
    await jobs.ensureChainJob();
    const failing = vi.spyOn(chain, 'chainPending').mockRejectedValueOnce(new Error('database unavailable'));
    await runner.tick();
    failing.mockRestore();
    const row = await prisma.scheduledJob.findUniqueOrThrow({ where: { dedupeKey: 'audit.chain:rolling' } });
    expect(row).toMatchObject({ status: 'pending', attempts: 1 });
    expect(row.lastError).toContain('database unavailable');
    await jobs.ensureChainJob(); // the next minute's arming resets it (a failed run never leaves the chain job dead)
    expect(await prisma.scheduledJob.findUniqueOrThrow({ where: { dedupeKey: 'audit.chain:rolling' } })).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
  });
});

// ------------------------------------------------------------------------------------------------------- values plain hashing cannot carry

/**
 * PostgreSQL accepts values the ordinary canonical text cannot carry (`rules/audit-hashable.ts`). Without the raw form, ONE such row,
 * inserted or edited by somebody who can write to the database, would stop the chaining for every later row and make the check throw
 * instead of giving a verdict (the last "ok" would stay on the screen), or would let a change keep the same hash. These rows stay in
 * the database from here on, so this describe is the last one.
 */
describe('a row PostgreSQL accepts but plain hashing cannot carry never stops the chain or the check', () => {
  /** name, the SQL of `occurred_at`, the SQL of `details` */
  const ODD_ROWS: Array<[string, string, string]> = [
    ['too-large-number', 'now()', `'{"n": 1e400}'::jsonb`],
    ['deeply-nested', 'now()', `(repeat('[', 3000) || repeat(']', 3000))::jsonb`],
    ['long-integer', 'now()', `'{"ref": 12345678901234567890}'::jsonb`],
    ['json-null', 'now()', `'null'::jsonb`],
    ['zero', 'now()', `'{"n": 0}'::jsonb`],
    ['no-details', 'now()', 'NULL'],
    ['year-12000', `'12000-01-01 00:00:00+00'::timestamptz`, 'NULL'],
    ['before-our-era', `'0045-03-15 12:00:00+00 BC'::timestamptz`, 'NULL'],
    ['infinity', `'infinity'::timestamptz`, 'NULL'],
    ['minus-infinity', `'-infinity'::timestamptz`, 'NULL'],
  ];
  const seqOf = new Map<string, { id: string; seq: number }>();
  const odd = (name: string) => seqOf.get(name)!;

  beforeAll(async () => {
    for (const [name, at, details] of ODD_ROWS) {
      await prisma.$executeRawUnsafe(`INSERT INTO audit_log (occurred_at, action, target_type, target_id, details) VALUES (${at}, 'test.odd.created', 'odd_row', '${name}', ${details})`);
    }
  }, 60000);

  it('the nightly run chains every one of them and the check gives a verdict: ok', async () => {
    const result = await jobs.runNightlyCheck();
    expect(result).toMatchObject({ ok: true, reason: null, brokenAtSeq: null });
    expect(await unchainedCount()).toBe(0);
    expect(result.rows).toBe(await prisma.auditChainRow.count());
    const rows = await prisma.$queryRaw<Array<{ id: string; name: string; seq: number }>>`
      SELECT l.id, l.target_id AS name, c.seq FROM audit_log l JOIN audit_chain c ON c.audit_id = l.id WHERE l.target_type = 'odd_row'`;
    expect(rows).toHaveLength(ODD_ROWS.length);
    for (const r of rows) seqOf.set(r.name, { id: r.id, seq: r.seq });
    // and again: the same stored values give the same form and the same hashes every time
    expect(await chain.verify('manual', { batchSize: 3 })).toMatchObject({ ok: true, rows: result.rows, headHash: result.headHash });
    expect(await chain.chainPending()).toEqual({ chained: 0, batches: 0, skipped: false });
  });

  it('the search still answers for them (no row can take the audit screen down)', async () => {
    const actor = { id: director, empId: 'ACV-0003', fullName: 'The Director', levelNumber: 2, roleKey: 'director' };
    const page = await t.app.get(AuditQueryService).search(actor, { recordType: 'odd_row', pageSize: '50' });
    expect(page.total).toBe(ODD_ROWS.length);
    expect(page.items.map((i) => i.recordId).sort()).toEqual(ODD_ROWS.map(([name]) => name).sort());
    expect(() => JSON.stringify(page)).not.toThrow();
  });

  /** name of the row to tamper with, what is done to it, the SQL (the row id is $1) */
  const EDITS: Array<[string, string, string]> = [
    ['zero', 'an ordinary row is given a number too large for JavaScript', `UPDATE audit_log SET details = '{"n": 1e400}'::jsonb WHERE id = $1::uuid`],
    ['zero', 'an ordinary row is given very deep nesting', `UPDATE audit_log SET details = (repeat('[', 3000) || repeat(']', 3000))::jsonb WHERE id = $1::uuid`],
    ['zero', 'zero becomes a number too small to tell from zero', `UPDATE audit_log SET details = ('{"n": 0.' || repeat('0', 400) || '1}')::jsonb WHERE id = $1::uuid`],
    ['zero', 'an ordinary time becomes infinity', `UPDATE audit_log SET occurred_at = 'infinity' WHERE id = $1::uuid`],
    ['zero', 'the same day and clock time, moved before our era', `UPDATE audit_log SET occurred_at = (to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.MS') || '+00 BC')::timestamptz WHERE id = $1::uuid`],
    ['zero', 'an ordinary time moves to the year 12000', `UPDATE audit_log SET occurred_at = '12000-01-01 00:00:00+00' WHERE id = $1::uuid`],
    ['long-integer', 'the last digit of a long number changes', `UPDATE audit_log SET details = '{"ref": 12345678901234567891}'::jsonb WHERE id = $1::uuid`],
    ['too-large-number', 'a number too large changes', `UPDATE audit_log SET details = '{"n": 1e401}'::jsonb WHERE id = $1::uuid`],
    ['infinity', 'infinity becomes minus infinity', `UPDATE audit_log SET occurred_at = '-infinity' WHERE id = $1::uuid`],
    ['no-details', 'no details becomes the JSON value null', `UPDATE audit_log SET details = 'null'::jsonb WHERE id = $1::uuid`],
    ['json-null', 'the JSON value null becomes no details', `UPDATE audit_log SET details = NULL WHERE id = $1::uuid`],
  ];

  it.each(EDITS)('tampering with the row "%s" (%s) is hash_mismatch at that row, never a crash', async (name, _what, sql) => {
    const { first, checks } = await tampered(async (tx) => {
      expect(await tx.$executeRawUnsafe(sql, odd(name).id)).toBe(1);
    });
    expect(reasonAndPlace(first)).toEqual({ ok: false, reason: 'hash_mismatch', brokenAtSeq: odd(name).seq });
    expect(checks.at(-1)).toMatchObject({ ok: false, reason: 'hash_mismatch', brokenAtSeq: odd(name).seq });
  });

  it('a row dated far in the future does not stop the one-minute run from chaining the rows written after it', async () => {
    await prisma.$executeRawUnsafe(`INSERT INTO audit_log (occurred_at, action, target_type, target_id) VALUES ('2999-01-01 00:00:00+00', 'test.future.created', 'future_row', 'F-1')`);
    expect(await chain.chainPending()).toMatchObject({ chained: 1 }); // now the newest chained time is far ahead (and "infinity" is in the chain too)
    const today = await prisma.auditLog.create({ data: { action: 'test.today.created', targetType: 'thing', targetId: 'TODAY-1' } });
    expect(await jobs.runChain()).toMatchObject({ chained: 1, skipped: false });
    expect(await prisma.auditChainRow.findUnique({ where: { auditId: today.id } })).not.toBeNull();
    expect(await chain.verify('manual')).toMatchObject({ ok: true });
  });
});
