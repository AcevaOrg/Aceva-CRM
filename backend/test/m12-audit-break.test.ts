import { auditIntegrityViewSchema } from '@aceva/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditChainJobs } from '../src/audit/audit-chain.jobs';
import { AuditChainService, type AuditCheckResult } from '../src/audit/audit-chain.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type SignedIn, type TestApp } from './helpers/app';
import { deliverAll } from './helpers/notifications';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 12, the audit chain: the check does not stop at the first break. A broken chain can never be repaired (the log and the chain
 * are insert-only), so a check that stopped there would never see, report or alert a later change.
 *
 * This file tampers FOR REAL (committed, as the database owner, with the log's guard off for one statement) and lets the real nightly
 * run, the real outbox readers and the real email delivery work: first row 57 is changed, later row 900. Because the break
 * is permanent, it has its own file, which empties the database when it ends.
 */
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const TOLD = [OWNER, DIRECTOR, CTO];
const TITLE = 'The audit log failed its integrity check';
const API = '/api/v1';

let t: TestApp;
let prisma: PrismaClient;
let chain: AuditChainService;
let jobs: AuditChainJobs;
let director: SignedIn;
const empOf = new Map<string, string>();
const emailOf = new Map<string, string>();

beforeAll(async () => {
  prisma = createTestPrisma();
  t = await createTestApp();
  chain = t.app.get(AuditChainService);
  jobs = t.app.get(AuditChainJobs);
  director = await t.signIn(DIRECTOR);
  for (const e of await prisma.employee.findMany({ select: { id: true, empId: true, officialEmail: true } })) {
    empOf.set(e.id, e.empId);
    if (e.officialEmail) emailOf.set(e.empId, e.officialEmail);
  }
  await prisma.auditLog.createMany({ data: Array.from({ length: 950 }, (_, i) => ({ action: 'test.fixture.created', targetType: 'thing', targetId: `T-${i}`, reason: `row ${i}` })) });
  const clean = await jobs.runNightlyCheck();
  expect(clean).toMatchObject({ ok: true, brokenRows: 0, newestBrokenAtSeq: null });
  expect(clean.rows).toBeGreaterThan(900);
  await deliverAll(t); // the readers start here
}, 180000);

afterAll(async () => {
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

/** Changes the audit row of one chain number, as somebody who owns the database could. */
async function tamper(seq: number): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('ALTER TABLE audit_log DISABLE TRIGGER audit_log_insert_only');
    expect(await tx.$executeRawUnsafe(`UPDATE audit_log SET reason = 'changed afterwards' WHERE id = (SELECT audit_id FROM audit_chain WHERE seq = $1::int)`, seq)).toBe(1);
    await tx.$executeRawUnsafe('ALTER TABLE audit_log ENABLE TRIGGER audit_log_insert_only');
  });
}

interface Night {
  result: AuditCheckResult;
  payload: unknown;
  bell: Array<{ to: string; dedupeKey: string; body: string | null }>;
  mailedTo: string[];
}

/** The nightly run and the delivery of its event: the verdict, the event, the bell rows and the alert mails it made. */
async function night(): Promise<Night> {
  await deliverAll(t); // whatever was waiting before
  t.mailer.clear();
  const known = (await prisma.outboxEvent.findMany({ where: { type: 'audit.integrity.checked' }, select: { id: true } })).map((e) => e.id);
  const result = await jobs.runNightlyCheck();
  const event = await prisma.outboxEvent.findFirstOrThrow({ where: { type: 'audit.integrity.checked', id: { notIn: known } } });
  await deliverAll(t);
  const rows = await prisma.notification.findMany({ where: { sourceEventId: event.id } });
  return {
    result,
    payload: event.payload,
    bell: rows.map((r) => ({ to: empOf.get(r.recipientId)!, dedupeKey: r.dedupeKey, body: r.body })).sort((a, b) => a.to.localeCompare(b.to)),
    mailedTo: t.mailer.sent.filter((m) => m.subject === `[Aceva] ${TITLE}`).map((m) => m.to).sort(),
  };
}

const failureRows = () => prisma.auditLog.findMany({ where: { action: 'audit.integrity.failed' }, orderBy: { occurredAt: 'asc' } });
const unchained = async (): Promise<number> => (await prisma.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM audit_log l WHERE NOT EXISTS (SELECT 1 FROM audit_chain c WHERE c.audit_id = l.id)`)[0].n;
const statusView = async () => auditIntegrityViewSchema.parse((await director.get(`${API}/audit/integrity`).expect(200)).body);
const keys = (suffix: string) => TOLD.map((empId) => `audit.chain:${suffix}:${empId}`);
const addresses = () => TOLD.map((empId) => emailOf.get(empId)!).sort();

describe('row 57 is changed, and later row 900', () => {
  it('row 57: the check, the event, the failure row, the status and the alerts (bell and mail) name it', async () => {
    await tamper(57);
    const first = await night();
    expect(first.result).toMatchObject({ ok: false, reason: 'hash_mismatch', brokenAtSeq: 57, newestBrokenAtSeq: 57, brokenRows: 1, failureRowWritten: true });
    expect(first.payload).toMatchObject({ ok: false, brokenAtSeq: 57, reason: 'hash_mismatch', newestBrokenAtSeq: 57, brokenRows: 1 });
    expect(first.bell.map((b) => b.dedupeKey)).toEqual(keys('57:57:1'));
    expect(first.mailedTo).toEqual(addresses());
    expect(await failureRows()).toHaveLength(1);
    expect(await statusView()).toMatchObject({ status: 'broken', brokenAt: 57, newestBrokenAt: 57, brokenRows: 1 });
  });

  it('the next night finds the same break: it is stored and reported, but no new failure row, bell notice or mail', async () => {
    const again = await night();
    expect(again.result).toMatchObject({ ok: false, brokenAtSeq: 57, newestBrokenAtSeq: 57, brokenRows: 1, failureRowWritten: false });
    expect(again.payload).toMatchObject({ ok: false, brokenAtSeq: 57, newestBrokenAtSeq: 57, brokenRows: 1 });
    expect(again.bell).toEqual([]);
    expect(again.mailedTo).toEqual([]);
    expect(await failureRows()).toHaveLength(1);
  });

  it('row 900 is changed too: the check still sees it behind the first break, reports it and alerts again', async () => {
    await tamper(900);
    const later = await night();
    expect(later.result).toMatchObject({ ok: false, reason: 'hash_mismatch', brokenAtSeq: 57, newestBrokenAtSeq: 900, brokenRows: 2, failureRowWritten: true });
    expect(later.payload).toMatchObject({ ok: false, brokenAtSeq: 57, newestBrokenAtSeq: 900, brokenRows: 2 });
    expect(later.bell.map((b) => b.dedupeKey)).toEqual(keys('57:900:2'));
    for (const row of later.bell) expect(row.body, row.to).toContain('at row 57:');
    for (const row of later.bell) expect(row.body, row.to).toContain('2 places in the log do not match; the newest is at row 900.');
    expect(later.mailedTo).toEqual(addresses());

    const rows = await failureRows();
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ actorId: null, targetType: 'audit_chain', targetId: '57', details: { brokenAtSeq: 57, newestBrokenAtSeq: 900, brokenRows: 2, reason: 'hash_mismatch' } });
    const check = await prisma.auditIntegrityCheck.findFirstOrThrow({ orderBy: { checkedAt: 'desc' } });
    expect(check).toMatchObject({ ok: false, brokenAtSeq: 57, reason: 'hash_mismatch', rowsChecked: later.result.rows });
    expect(await statusView()).toMatchObject({ status: 'broken', brokenAt: 57, reason: 'hash_mismatch', newestBrokenAt: 900, brokenRows: 2 });
  });

  it('and an unchanged break stays at one alert: the night after says the same and tells nobody again', async () => {
    const again = await night();
    expect(again.result).toMatchObject({ ok: false, brokenAtSeq: 57, newestBrokenAtSeq: 900, brokenRows: 2, failureRowWritten: false });
    expect(again.bell).toEqual([]);
    expect(again.mailedTo).toEqual([]);
    expect(await failureRows()).toHaveLength(2);
    expect(await prisma.notification.count({ where: { title: TITLE } })).toBe(TOLD.length * 2); // two breaks found, one notice each
  });

  it('the failure rows themselves are chained and checked: changing the newest one is one more broken row', async () => {
    await chain.chainPending();
    const [, newest] = await failureRows();
    const { seq } = await prisma.auditChainRow.findUniqueOrThrow({ where: { auditId: newest.id } });
    await tamper(seq);
    const after = await night();
    expect(after.result).toMatchObject({ ok: false, brokenAtSeq: 57, newestBrokenAtSeq: seq, brokenRows: 3, failureRowWritten: true });
    expect(after.bell.map((b) => b.dedupeKey)).toEqual(keys(`57:${seq}:3`));
    expect(await statusView()).toMatchObject({ newestBrokenAt: seq, brokenRows: 3 });
  });

  it('the status also says how old the last check is and how many rows wait to be chained', async () => {
    await chain.chainPending();
    const before = await statusView();
    expect(before.checkAgeHours).toBe(0);
    expect(before.waitingRows).toBe(await unchained());
    await prisma.auditLog.createMany({ data: Array.from({ length: 5 }, (_, i) => ({ action: 'test.waiting.created', targetType: 'thing', targetId: `W-${i}` })) });
    const after = await statusView();
    expect(after.waitingRows).toBe(before.waitingRows + 5);
    expect(after.waitingRows).toBe(await unchained());
    await chain.chainPending();
    expect((await statusView()).waitingRows).toBe(0);
  });
});
