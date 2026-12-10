import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  auditIntegrityViewSchema,
  backupStatusViewSchema,
  homeDashboardViewSchema,
  notificationViewSchema,
  type HomeDashboardView,
  type HomeVariant,
  type HomeWidgetView,
  type NotificationView,
} from '@aceva/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_PURPOSE, buildDemoFinancePlan, seedDemoFinance } from '../prisma/seed-demo-finance';
import { DEMO_NOTICE_KEY_PREFIX, DEMO_NOTICE_RECIPIENTS, DEMO_RESTORE_TEST_NOTE, DEMO_SAMPLE_NOTE, buildDemoSystemPlan, seedDemoSystem } from '../prisma/seed-demo-system';
import { DEMO_EMPLOYEES } from '../prisma/seed-data';
import { AuditChainService } from '../src/audit/audit-chain.service';
import { BackupAuditAnchors } from '../src/backup/backup-audit-anchors';
import { BackupService } from '../src/backup/backup.service';
import { pkInstant } from '../src/common/pakistan-time';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, type TestApp } from './helpers/app';
import { testDatabaseUrl } from './helpers/env';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * The whole demo seed as `db:seed` loads it (the demo books, then the Module 12 notices and backup rows) against the real database and
 * the real endpoints. The harness never loads the demo, so this file loads it itself:
 *   - a second run, the same day or later, adds nothing;
 *   - the bell shows each of the four people their own demo notices and nobody else's (the others have an empty bell);
 *   - the backup status shows the made-up runs honestly: not configured, not off-site, nothing scheduled, no reference, checksum or key;
 *   - the audit log with the demo books chains and the check is OK, and stays OK after the second run; the demo backup rows are no
 *     anchor of the check, so they can never make a false mismatch;
 *   - Home works for the Director, the CTO, Finance and a developer on the demo data, with no widget in error;
 *   - `prisma/seed.ts` itself loads it all, and leaves it all out with SEED_DEMO_FINANCE=0.
 * Every date is explicit: the books and the notices are loaded as on TODAY, and the application clock is set to noon that day.
 */
const TODAY = '2026-11-24';
const API = '/api/v1';
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEVELOPER = 'ACV-0006';
const SALES = 'ACV-0009';
const FINANCE = 'ACV-0010';
const NOON = pkInstant(TODAY, 12 * 60);

let t: TestApp;
let prisma: PrismaClient;
let appOpen = false;
const empUuid = new Map<string, string>();
/** The number of the waiting demo entry (from the database sequence). */
let waitingNumber = '';

const tables = ['journalEntry', 'journalLine', 'auditLog', 'invoice', 'bill', 'payment', 'party', 'financeProject', 'exchangeRate', 'notification', 'notificationDelivery', 'backupRun', 'backupRestoreTest', 'outboxEvent'] as const;
async function counts(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const name of tables) out[name] = await (prisma[name] as unknown as { count: () => Promise<number> }).count();
  return out;
}

/** The plan the seed must have written: the pure builder with the waiting entry's number as the database gave it. */
async function expectedPlan() {
  const waiting = await prisma.journalEntry.findFirstOrThrow({ where: { sourceRef: 'demo-037', purpose: DEMO_PURPOSE } });
  const names = Object.fromEntries((await prisma.employee.findMany({ select: { empId: true, fullName: true } })).map((p) => [p.empId, p.fullName]));
  return buildDemoSystemPlan({ today: TODAY, pendingEntry: { number: waiting.number, submittedAt: waiting.submittedAt! }, names, nowMs: Date.now() });
}

/** The bell as the screens read it: the newest notices (a list), and the number of unread ones. */
const bellOf = async (who: string): Promise<{ items: NotificationView[]; unread: number }> => {
  const res = await t.as(who).get(`${API}/notifications`).expect(200);
  const items = (res.body as unknown[]).map((item) => notificationViewSchema.parse(item));
  const count = (await t.as(who).get(`${API}/notifications/unread-count`).expect(200)).body as { count: number };
  return { items, unread: count.count };
};

beforeAll(async () => {
  t = await createTestApp();
  appOpen = true;
  t.clock.set(NOON);
  await t.signInAll();
  prisma = createTestPrisma();
  for (const p of await prisma.employee.findMany({ select: { id: true, empId: true } })) empUuid.set(p.empId, p.id);
}, 180000);
afterAll(async () => {
  if (appOpen) await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('loading the whole demo twice', () => {
  it('the harness database has no demo notices, no backup runs and no demo entries', async () => {
    expect(await prisma.notification.count()).toBe(0);
    expect(await prisma.backupRun.count()).toBe(0);
    expect(await prisma.backupRestoreTest.count()).toBe(0);
    expect(await prisma.journalEntry.count()).toBe(0);
  });

  it('the first run: the books, then 12 notices, 8 backup runs and 1 restore test; no email, no event and no audit row for the new part', async () => {
    const finance = await seedDemoFinance(prisma, TODAY);
    expect(finance).toMatchObject({ entriesCreated: 37, posted: 36, pending: 1 });
    const before = await counts();
    const system = await seedDemoSystem(prisma, TODAY);
    expect(system).toEqual({ notificationsAdded: 12, notificationsThere: 0, backups: 'added', backupRunsAdded: 8, restoreTestsAdded: 1 });
    const after = await counts();
    expect(after).toMatchObject({ notification: 12, backupRun: 8, backupRestoreTest: 1 });
    expect([after.auditLog, after.outboxEvent, after.notificationDelivery]).toEqual([before.auditLog, before.outboxEvent, before.notificationDelivery]);
    expect(after.notificationDelivery).toBe(0); // no email is ever queued for a made-up notice
    waitingNumber = (await prisma.journalEntry.findFirstOrThrow({ where: { sourceRef: 'demo-037' } })).number;
  }, 120000);

  it('the rows are what the pure plan says: demo keys, and the backups are succeeded demo runs with no audit head', async () => {
    const plan = await expectedPlan();
    const notices = await prisma.notification.findMany();
    expect(notices.every((n) => n.dedupeKey.startsWith(DEMO_NOTICE_KEY_PREFIX) && n.sourceEventId === null)).toBe(true);
    const byKey = new Map(notices.map((n) => [n.dedupeKey, n]));
    for (const want of plan.notices) {
      const row = byKey.get(want.dedupeKey);
      expect(row, want.dedupeKey).toMatchObject({ recipientId: empUuid.get(want.recipient), type: want.type, title: want.title, body: want.body, link: want.link });
      expect(row!.createdAt.getTime()).toBeLessThanOrEqual(Date.now());
      expect(row!.readAt === null).toBe(want.readAt === null);
    }
    const runs = await prisma.backupRun.findMany({ orderBy: { startedAt: 'asc' } });
    expect(runs.map((r) => [r.startedAt.toISOString(), r.isMonthly])).toEqual(plan.backupRuns.map((r) => [r.startedAt.toISOString(), r.isMonthly]));
    expect(runs.every((r) => r.target === 'demo' && r.status === 'succeeded' && r.trigger === 'scheduled' && r.triggeredBy === null && r.keyId === 'demo')).toBe(true);
    expect(runs.every((r) => r.auditHeadSeq === null && r.auditHeadHash === null && r.prunedAt === null && r.error === null)).toBe(true);
    expect(runs.every((r) => r.dbRef!.startsWith('demo/') && r.startedAt.getTime() < NOON.getTime())).toBe(true);
    const test = await prisma.backupRestoreTest.findFirstOrThrow();
    expect(test).toMatchObject({ kind: 'automatic', ok: true, testedBy: null, checks: null, note: DEMO_RESTORE_TEST_NOTE, runId: runs.find((r) => r.isMonthly)!.id });
  });

  it('a second run adds nothing, on the same day or a later one', async () => {
    const before = await counts();
    for (const day of [TODAY, '2026-12-20']) {
      const finance = await seedDemoFinance(prisma, day);
      expect(finance.entriesCreated).toBe(0);
      const system = await seedDemoSystem(prisma, day);
      expect(system, day).toEqual({ notificationsAdded: 0, notificationsThere: 12, backups: 'already_there', backupRunsAdded: 0, restoreTestsAdded: 0 });
    }
    expect(await counts()).toEqual(before);
    expect(before).toMatchObject({ journalEntry: buildDemoFinancePlan(TODAY).entries.length, notification: 12, backupRun: 8, backupRestoreTest: 1 });
  }, 120000);
});

describe('the audit log check on the demo data', () => {
  it('every audit row of the demo books chains, and the check is OK (the demo backup rows are no anchor)', async () => {
    const chain = t.app.get(AuditChainService);
    await chain.chainPending();
    const logged = await prisma.auditLog.count();
    expect(await prisma.auditChainRow.count()).toBe(logged);
    const [{ missing }] = await prisma.$queryRaw<Array<{ missing: number }>>`
      SELECT count(*)::int AS missing FROM audit_log l
      WHERE l.action LIKE 'finance.%' AND NOT EXISTS (SELECT 1 FROM audit_chain c WHERE c.audit_id = l.id)`;
    expect(missing).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: 'finance.entry.approved' } })).toBe(36);
    expect(await t.app.get(BackupAuditAnchors).outsideAnchors(prisma)).toEqual([]);

    const first = await chain.verify('manual');
    expect(first).toMatchObject({ ok: true, reason: null, brokenAtSeq: null, rows: logged, headSeq: logged, anchor: null, failureRowWritten: false });
    expect(await prisma.auditLog.count({ where: { action: 'audit.integrity.failed' } })).toBe(0);
  });

  it('after another run of the seed the check is still OK, now compared with the head of the first check', async () => {
    const chain = t.app.get(AuditChainService);
    await seedDemoFinance(prisma, TODAY);
    await seedDemoSystem(prisma, TODAY);
    await chain.chainPending();
    const second = await chain.verify('job');
    expect(second).toMatchObject({ ok: true, reason: null, brokenAtSeq: null, failureRowWritten: false });
    expect(second.anchor).toMatchObject({ source: 'previous_check' });
    const res = await t.as(DIRECTOR).get(`${API}/audit/integrity`).expect(200);
    expect(auditIntegrityViewSchema.parse(res.body)).toMatchObject({ status: 'ok', ok: true, rows: second.rows });
  });
});

describe('the bell, through the real routes', () => {
  it('each of the Director, Finance, the CTO and the developer sees exactly their own 3 demo notices, 2 unread', async () => {
    const plan = await expectedPlan();
    for (const who of DEMO_NOTICE_RECIPIENTS) {
      const bell = await bellOf(who);
      const mine = plan.notices.filter((n) => n.recipient === who);
      expect(bell.items.map((i) => i.title).sort(), who).toEqual(mine.map((n) => n.title).sort());
      expect(bell.unread, who).toBe(2);
      expect(bell.items.filter((i) => !i.read), who).toHaveLength(2);
      expect(bell.items.map((i) => Date.parse(i.at)), who).toEqual(bell.items.map((i) => Date.parse(i.at)).sort((a, b) => b - a));
      const owners = await prisma.notification.findMany({ where: { id: { in: bell.items.map((i) => i.id) } }, select: { recipientId: true } });
      expect(owners.every((o) => o.recipientId === empUuid.get(who)), who).toBe(true);
      expect((await t.as(who).get(`${API}/notifications/unread-count`).expect(200)).body, who).toEqual({ count: 2 });
    }
  });

  it('the Director\'s journal entry notice is the entry that really waits; the other notices say they are samples', async () => {
    const director = await bellOf(DIRECTOR);
    const waiting = director.items.find((i) => i.title === `Journal entry ${waitingNumber} needs your approval`);
    expect(waiting).toMatchObject({ type: 'approval_waiting', link: '/approvals', read: false, essential: true, body: 'Prepared by Sana Malik.' });
    for (const who of DEMO_NOTICE_RECIPIENTS) {
      for (const item of (await bellOf(who)).items) {
        if (item.id !== waiting!.id) expect(item.body!.endsWith(DEMO_SAMPLE_NOTE), `${who} ${item.title}`).toBe(true);
      }
    }
  });

  it('nobody else has a notice, and nobody can see or mark another person\'s', async () => {
    const others = [...DEMO_EMPLOYEES.map((p) => p.empId).filter((id) => !DEMO_NOTICE_RECIPIENTS.includes(id))];
    expect(others).toEqual(expect.arrayContaining([OWNER, SALES]));
    for (const who of others) {
      const bell = await bellOf(who);
      expect([who, bell.items.length, bell.unread]).toEqual([who, 0, 0]);
    }
    const all = new Map<string, string>();
    for (const who of DEMO_NOTICE_RECIPIENTS) {
      for (const item of (await bellOf(who)).items) {
        expect(all.has(item.id), `${item.title} shown to ${all.get(item.id)} and ${who}`).toBe(false);
        all.set(item.id, who);
      }
    }
    expect(all.size).toBe(12);
    const developerIds = [...all].filter(([, who]) => who === DEVELOPER).map(([id]) => id);
    for (const who of [DIRECTOR, SALES]) {
      expect((await t.as(who).post(`${API}/notifications/read`).send({ ids: developerIds }).expect(200)).body, who).toEqual({ updated: 0 });
    }
    expect((await bellOf(DEVELOPER)).unread).toBe(2);
  });
});

describe('the backup status shows the demo runs honestly', () => {
  it('for the Director, the CTO and the Owner: not configured, not off-site, nothing scheduled, 7 listed, 8 daily and 1 monthly copy', async () => {
    for (const who of [DIRECTOR, CTO, OWNER]) {
      const res = await t.as(who).get(`${API}/backups/status`).expect(200);
      const s = backupStatusViewSchema.parse(res.body);
      expect(s, who).toMatchObject({ configured: false, offsite: false, nextBackupAt: null, running: false, encrypted: true, dailyCopies: 8, monthlyCopies: 1 });
      // The newest demo run is 23 Nov 02:00 Pakistan time: at noon on the 24th no real backup has run for 34 hours.
      expect([s.lastBackupAt, s.ok], who).toEqual(['2026-11-22T21:00:00.000Z', false]);
      expect(s.recent.map((r) => [r.at.slice(0, 10), r.kind, r.trigger, r.status]), who).toEqual(
        ['22', '21', '20', '19', '18', '17', '16'].map((d) => [`2026-11-${d}`, 'daily', 'scheduled', 'succeeded']),
      );
      expect(s.recent.every((r) => r.ok && r.sizeMb > 0 && r.durationMin >= 1), who).toBe(true);
      expect(s.restoreTests, who).toHaveLength(1);
      expect(s.lastRestoreTest, who).toEqual({ at: '2026-11-01T22:00:00.000Z', ok: true, by: 'system', durationMin: 1, note: DEMO_RESTORE_TEST_NOTE, kind: 'automatic', checks: null });
      // no reference, checksum or key label of a run is ever in the answer
      expect(JSON.stringify(res.body), who).not.toMatch(/demo\/|[0-9a-f]{64}|keyId|dbRef/);
    }
  });

  it('Finance and a developer may not see the backups', async () => {
    for (const who of [FINANCE, DEVELOPER]) await t.as(who).get(`${API}/backups/status`).expect(403);
  });

  it('retention never touches a demo run, even far in the future', async () => {
    t.clock.set(pkInstant('2028-01-15', 12 * 60));
    try {
      expect(await t.app.get(BackupService).prune()).toMatchObject({ pruned: 0, failed: 0 });
      expect(await prisma.backupRun.count({ where: { target: 'demo', prunedAt: null } })).toBe(8);
    } finally {
      t.clock.set(NOON);
    }
  });
});

describe('Home on the demo data', () => {
  const PEOPLE: Array<{ who: string; variant: HomeVariant }> = [
    { who: DIRECTOR, variant: 'director' },
    { who: CTO, variant: 'cto' },
    { who: FINANCE, variant: 'finance' },
    { who: DEVELOPER, variant: 'employee' },
  ];
  const homeOf = async (who: string): Promise<HomeDashboardView> => {
    const res = await t.as(who).get(`${API}/dashboard/home`).expect(200);
    return homeDashboardViewSchema.parse(res.body);
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dataOf = (home: HomeDashboardView, key: string): any => {
    const w: HomeWidgetView | undefined = home.widgets.find((x) => x.key === key);
    if (!w || w.state !== 'ok') throw new Error(`${key} of ${home.variant}: ${JSON.stringify(w)}`);
    return w.data;
  };

  it('works for the Director, the CTO, Finance and a developer, with no widget in error', async () => {
    for (const { who, variant } of PEOPLE) {
      const home = await homeOf(who);
      expect(home.variant, who).toBe(variant);
      expect(home.widgets.length, who).toBeGreaterThan(0);
      expect(home.widgets.filter((w) => w.state === 'error').map((w) => w.key), who).toEqual([]);
    }
  });

  it('the Director\'s approvals hold the waiting demo entry; the CTO sees the checked audit log and the honest backup card', async () => {
    const approvals = dataOf(await homeOf(DIRECTOR), 'approvals');
    expect(approvals.byType.journal_entry).toBe(1);
    expect(approvals.items.find((i: { type: string }) => i.type === 'journal_entry')).toMatchObject({ refNumber: waitingNumber, requester: FINANCE });
    const cto = await homeOf(CTO);
    expect(dataOf(cto, 'security_alerts').chain).toMatchObject({ status: 'ok' });
    expect(dataOf(cto, 'backup')).toMatchObject({ configured: false, offsite: false, nextBackupAt: null, dailyCopies: 8, monthlyCopies: 1, lastRestoreTest: { ok: true } });
  });
});

describe('prisma/seed.ts (what "npm run db:seed" runs), on the test database only', () => {
  const backend = resolve(__dirname, '..');
  const runSeed = (demoSwitch: string): string => {
    const url = testDatabaseUrl(); // refuses a database whose name does not contain "test"
    // DATABASE_URL is set here, so the .env file that seed.ts reads cannot point it anywhere else.
    return execSync('npx tsx prisma/seed.ts', { cwd: backend, encoding: 'utf8', stdio: 'pipe', timeout: 180_000, env: { ...process.env, DATABASE_URL: url, NODE_ENV: 'test', SEED_DEMO_FINANCE: demoSwitch } });
  };
  const rowsNow = async () => {
    const fresh = createTestPrisma();
    try {
      return [await fresh.journalEntry.count(), await fresh.notification.count(), await fresh.backupRun.count(), await fresh.backupRestoreTest.count()];
    } finally {
      await fresh.$disconnect();
    }
  };

  beforeAll(async () => {
    await t.close();
    appOpen = false;
    await resetTestDatabase();
  }, 180000);

  it('with SEED_DEMO_FINANCE=0: the people only, none of the demo', async () => {
    expect(runSeed('0')).toMatch(/demo notices and demo backup rows skipped/);
    expect(await rowsNow()).toEqual([0, 0, 0, 0]);
  }, 200000);

  it('with the switch unset: the books, then the notices and the backup rows; a second run adds nothing', async () => {
    const first = runSeed('');
    expect(first).toMatch(/Demo finance data: 37 entries added/);
    expect(first).toMatch(/Demo notices and backups: 12 bell notices added, 0 already there; 8 made-up backup runs and 1 restore test added\./);
    expect(await rowsNow()).toEqual([37, 12, 8, 1]);
    const second = runSeed('');
    expect(second).toMatch(/Demo notices and backups: 0 bell notices added, 12 already there; demo backup rows already there\./);
    expect(await rowsNow()).toEqual([37, 12, 8, 1]);
  }, 400000);
});
