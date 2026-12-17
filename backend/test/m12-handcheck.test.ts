import { execSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import {
  auditIntegrityViewSchema,
  auditPageViewSchema,
  backupStatusViewSchema,
  ESSENTIAL_NOTIFICATION_TYPES,
  homeDashboardViewSchema,
  notificationViewSchema,
  type AuditRecordView,
  type BackupStatusView,
  type HomeDashboardView,
  type HomeWidgetView,
  type InsightKpisView,
  type NotificationView,
} from '@aceva/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedDemoFinance } from '../prisma/seed-demo-finance';
import { seedDemoSystem } from '../prisma/seed-demo-system';
import { AuditChainJobs } from '../src/audit/audit-chain.jobs';
import { BackupService } from '../src/backup/backup.service';
import { DUMP_SOURCE, RESTORE_LISTER, type DumpSource, type RestoreLister } from '../src/backup/backup.tokens';
import { PARTIAL_MARKER } from '../src/backup/backup-target';
import type { PgDumpRun } from '../src/backup/pg-dump.runner';
import { RestoreTesterService } from '../src/backup/restore-tester.service';
import { CORE_TABLES } from '../src/backup/rules/restore-core-tables';
import { pkInstant } from '../src/common/pakistan-time';
import { parseCsv } from '../src/finance/statement-csv';
import type { PrismaClient } from '../src/generated/prisma/client';
import { createTestApp, TEST_PASSWORD, type Client, type TestApp } from './helpers/app';
import { testDatabaseUrl } from './helpers/env';
import { accountId, API, DIRECTOR, FINANCE, OWNER } from './helpers/finance-fixtures';
import { deliverAll } from './helpers/notifications';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * The hand check of Module 12 (docs/M12-ACCEPTANCE.md, "How to check Module 12 by hand") worked through the real endpoints on the demo
 * data, as the people it names: the Director ACV-0003 (Bilal Ahmed), Finance ACV-0010 (Sana Malik), the Owner ACV-0001 (Hamza
 * Qureshi), the CTO ACV-0004 (Omar Farooq) and the developer ACV-0006 (Fahad Khan). It loads the demo books and the Module 12 demo rows
 * exactly as `npm run db:seed` does, looked at as on 24 November 2026 (the fake clock is set to noon that day before anybody signs in).
 * The server's jobs are run by hand (the tests switch background work off): the chain check through its job handler, the notices by
 * ticking the real outbox dispatcher (the older mailers), draining the two notice readers and running the email sender of the
 * notification core, the manual backup and the restore check through their job handlers.
 * Backups use the real `pg_dump` and `pg_restore` of this computer (D:/PostgreSQL/17/bin) into a folder on the temporary drive, so the
 * restore script of step 16 runs for real (read only). Where those programs are missing, a made dump is injected instead (as in
 * `m12-backup.test.ts`) and only the script step is skipped, with a message.
 * Screens are not clicked here: the words the sheet quotes from the website were compared with the website's code.
 * When the document changes a figure or a message, this file must change with it.
 */
const TODAY = '2026-11-24';
const CTO = 'ACV-0004';
const DEVELOPER = 'ACV-0006';
const PG_BIN = 'D:/PostgreSQL/17/bin';
const REAL_TOOLS = existsSync(join(PG_BIN, 'pg_dump.exe')) && existsSync(join(PG_BIN, 'pg_restore.exe'));
if (!REAL_TOOLS) console.warn('m12-handcheck: pg_dump and pg_restore are not in D:/PostgreSQL/17/bin: a made dump is used and the restore script step is skipped');
const FORBIDDEN = { statusCode: 403, code: 'forbidden', message: 'You do not have access to this' };
const NOT_FOUND = { statusCode: 404, code: 'not_found', message: 'Not found' };
const AUDIT_HEADER = 'seq,at,emp_id,module,action,raw_action,outcome,record_type,record_id,summary,reason,changes,hash,prev_hash';
const FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0';
const KEY = randomBytes(32);

let t: TestApp;
let prisma: PrismaClient;
let ROOT = '';
const savedEnv: Record<string, string | undefined> = {};

/** `expect.soft`: a wrong figure does not stop the run, so one run lists everything the document has wrong. */
const soft = (value: unknown, message?: string) => expect.soft(value, message);

// ------------------------------------------------------------------------------------------------------------- the made dump (only without the real programs)

class MadeDump implements DumpSource {
  readonly payload = randomBytes(200_000); // big enough to show as more than 0.0 MB, as a real dump does
  start(): PgDumpRun {
    const stream = new PassThrough();
    const done = new Promise<{ exitCode: 0; stderr: string; durationMs: number }>((resolveDone) => {
      setTimeout(() => {
        stream.end(this.payload);
        resolveDone({ exitCode: 0, stderr: '', durationMs: 1 });
      }, 0);
    });
    return { stream, done };
  }
  async version(): Promise<string | null> {
    return '17.99';
  }
}
const madeLister: RestoreLister = {
  async list(plain) {
    let bytes = 0;
    for await (const piece of plain) bytes += piece.length;
    if (bytes === 0) throw new Error('nothing to list');
    return [';', '; Selected TOC Entries:', ';', ...CORE_TABLES.map((name, i) => `${200 + i}; 1259 31${i} TABLE public ${name} aceva_app`)].join('\n');
  },
};

// ------------------------------------------------------------------------------------------------------------- helpers

async function getJson<T>(who: string, path: string): Promise<T> {
  const r = await t.as(who).get(`${API}${path}`);
  expect(r.status, `${who} GET ${path}: ${JSON.stringify(r.body).slice(0, 300)}`).toBe(200);
  return r.body as T;
}
const auditPage = async (query = '', who: string = DIRECTOR) => auditPageViewSchema.parse(await getJson(who, `/audit${query ? `?${query}` : ''}`));
const integrity = async (who: string = DIRECTOR) => auditIntegrityViewSchema.parse(await getJson(who, '/audit/integrity'));
/** The bell's list: the person's newest notices (at most 100). The number on the bell is `unread`, the server's own count. */
const bell = async (who: string): Promise<NotificationView[]> => notificationViewSchema.array().parse(await getJson(who, '/notifications'));
const unread = async (who: string): Promise<number> => (await getJson<{ count: number }>(who, '/notifications/unread-count')).count;
const backupStatus = async (who: string = DIRECTOR): Promise<BackupStatusView> => backupStatusViewSchema.parse(await getJson(who, '/backups/status'));
const homeOf = async (who: string): Promise<HomeDashboardView> => homeDashboardViewSchema.parse(await getJson(who, '/dashboard/home'));
const widgetOf = (home: HomeDashboardView, key: string): HomeWidgetView => {
  const w = home.widgets.find((x) => x.key === key);
  if (!w) throw new Error(`${home.variant} has no widget ${key}`);
  return w;
};

/**
 * Everything the server does on its timers, in the order a notice travels: the older mailers, the two notice readers, the email
 * sender. Several rounds, because a consumer may write a new event.
 */
async function drain(): Promise<void> {
  for (let i = 0; i < 12; i++) {
    await deliverAll(t);
    if ((await prisma.outboxEvent.count({ where: { processedAt: null, attempts: 0 } })) === 0) return;
  }
}

/** The email row the notification core keeps for one notice of one person, found by the notice's title. */
async function emailRowOf(empId: string, title: string): Promise<{ status: string; note: string | null }> {
  const rows = await prisma.notificationDelivery.findMany({ where: { notification: { recipient: { empId }, title } }, select: { status: true, note: true } });
  expect(rows, `${empId}: ${title}`).toHaveLength(1);
  return rows[0];
}

const addressOf = async (empId: string): Promise<string> => (await prisma.employee.findUniqueOrThrow({ where: { empId } })).officialEmail!;
const mailsTo = (address: string, subject: string) => t.mailer.sent.filter((m) => m.to === address && m.subject === subject);

/** A "confirm again" on the session of a second browser (the harness helper knows only the sessions of signInAll). */
const forgetStepUp = (empId: string) => prisma.session.updateMany({ where: { employee: { empId } }, data: { stepUpAt: null } });

/**
 * The finished objects in one folder of the backup folder. The target writes under a temporary `.partial-` name and then removes that
 * second name. On a folder that does not allow deleting files (this drive, and any new folder on drive D: of the development computer
 * until the person gets the delete right) the second name stays: it is never listed and never restored.
 */
const finished = (folder: string): string[] => readdirSync(join(ROOT, folder)).filter((name) => !name.includes(PARTIAL_MARKER));

/** What the website writes under an automatic restore check (frontend settings-backups.tsx, checksText). */
const checksText = (c: NonNullable<BackupStatusView['restoreTests'][number]['checks']>): string =>
  [
    c.decrypted ? 'Decrypted' : 'Could not be decrypted',
    c.sha256 ? 'checksum matches' : 'checksum differs',
    c.tocEntries === null ? null : `${c.tocEntries} entries in the database list`,
    c.filesOk === undefined ? null : c.filesOk ? 'files match' : 'files do not match',
    c.restoredToScratch ? 'restored to a test database' : 'not restored into a database',
  ]
    .filter(Boolean)
    .join(' · ');

// state handed from step to step
let waitingNumber = '';
let handEntry = { id: '', number: '', status: '' };
let largeEntry = { id: '', number: '', status: '' };

beforeAll(async () => {
  ROOT = mkdtempSync(join(tmpdir(), 'aceva-backups-handcheck-'));
  if (/^[cC]:/.test(resolve(ROOT))) throw new Error('The backup folder must not be on drive C:. Run with TMP and TEMP set to D:/aceva-work/scratch/tmp');
  for (const name of ['BACKUP_ENABLED', 'BACKUP_TARGET', 'BACKUP_LOCAL_DIR', 'BACKUP_ENCRYPTION_KEY', 'BACKUP_ENCRYPTION_KEY_ID', 'BACKUP_PG_DUMP_PATH', 'BACKUP_PG_RESTORE_PATH']) savedEnv[name] = process.env[name];
  // the five BACKUP_* lines of docs/SETUP.md, "Module 12 setup", section 3
  process.env.BACKUP_ENABLED = 'true';
  process.env.BACKUP_LOCAL_DIR = ROOT;
  process.env.BACKUP_ENCRYPTION_KEY = KEY.toString('base64');
  process.env.BACKUP_PG_DUMP_PATH = PG_BIN;
  process.env.BACKUP_PG_RESTORE_PATH = PG_BIN;
  delete process.env.BACKUP_TARGET;
  delete process.env.BACKUP_ENCRYPTION_KEY_ID;
  t = await createTestApp(REAL_TOOLS ? {} : { overrides: [{ provide: DUMP_SOURCE, useValue: new MadeDump() }, { provide: RESTORE_LISTER, useValue: madeLister }] });
  t.clock.set(pkInstant(TODAY, 12 * 60)); // set BEFORE anybody signs in
  prisma = createTestPrisma();
  expect(await seedDemoFinance(prisma, TODAY)).toMatchObject({ entriesCreated: 37, posted: 36, pending: 1 });
  expect(await seedDemoSystem(prisma, TODAY)).toEqual({ notificationsAdded: 12, notificationsThere: 0, backups: 'added', backupRunsAdded: 8, restoreTestsAdded: 1 });
  waitingNumber = (await prisma.journalEntry.findFirstOrThrow({ where: { sourceRef: 'demo-037' } })).number;
  mkdirSync(join(t.storageRoot, 'documents'), { recursive: true });
  writeFileSync(join(t.storageRoot, 'documents', 'handcheck.txt'), 'one uploaded file');
  await t.signInAll();
  await drain(); // the first sign-ins only set each person's baseline
}, 600_000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await resetTestDatabase();
}, 120_000);

// ============================================================================================================= get ready

describe('get ready', () => {
  it('the people have the names the document gives', async () => {
    const people = await prisma.employee.findMany({ where: { empId: { in: [OWNER, DIRECTOR, CTO, DEVELOPER, FINANCE] } }, select: { empId: true, fullName: true, officialEmail: true } });
    soft(Object.fromEntries(people.map((p) => [p.empId, p.fullName]))).toEqual({ 'ACV-0001': 'Hamza Qureshi', 'ACV-0003': 'Bilal Ahmed', 'ACV-0004': 'Omar Farooq', 'ACV-0006': 'Fahad Khan', 'ACV-0010': 'Sana Malik' });
    soft(people.find((p) => p.empId === DIRECTOR)?.officialEmail).toBe('bilal@acevatech.com');
    soft(await prisma.notification.count()).toBeGreaterThanOrEqual(12);
  });

  it('before the first check the status is "never checked"; started after 01:45, the check of the day is due at once', async () => {
    soft(await integrity()).toMatchObject({ status: 'never_checked', checkedAt: null });
    const jobs = t.app.get(AuditChainJobs);
    soft(await jobs.ensureCheckJobs()).toBe(2);
    const today = await prisma.scheduledJob.findFirstOrThrow({ where: { type: 'audit.chain_check' }, orderBy: { runAt: 'asc' } });
    soft(today.runAt.toISOString(), 'today at 01:45 Pakistan time, already past at noon').toBe(pkInstant(TODAY, 105).toISOString());
    soft(today.runAt.getTime()).toBeLessThan(t.clock.now().getTime());
    const result = await jobs.runNightlyCheck(); // what the job does
    expect(result).toMatchObject({ ok: true, reason: null });
    await drain();
  });
});

// ============================================================================================================= the audit log

describe('step 1: the audit log screen (Director)', () => {
  it('the card: verified, the rows, how old the check is, the newest fingerprint; a new row is not chained yet', async () => {
    const status = await integrity();
    soft(status).toMatchObject({ status: 'ok', ok: true, checkAgeHours: 0 });
    soft(status.rows).toBeGreaterThan(100);
    soft(status.headSeq).toBe(status.rows);
    soft(status.headHash).toMatch(/^[0-9a-f]{64}$/);
    await t.stepUp(OWNER); // any new audit row
    const page = await auditPage();
    soft(page.items[0]).toMatchObject({ seq: null, hash: null, prevHash: null });
    const chained = page.items.find((r) => r.hash !== null)!;
    soft(chained.hash).toMatch(/^[0-9a-f]{64}$/);
    soft((await integrity()).waitingRows).toBeGreaterThanOrEqual(1);
    soft(page.pageSize).toBe(100);
    soft(page.total).toBeGreaterThan(page.items.length);
  });
});

describe('step 2: search', () => {
  it('(a) Sana Malik, module Ledger, action Created: only her created ledger rows, the demo entries among them', async () => {
    const page = await auditPage('empId=ACV-0010&module=Ledger&action=create&pageSize=500');
    soft(new Set(page.items.map((r) => `${r.empId}|${r.module}|${r.action}`))).toEqual(new Set(['ACV-0010|Ledger|create']));
    soft(new Set(page.items.map((r) => r.rawAction))).toContain('finance.entry.created');
    soft(page.items.filter((r) => r.rawAction === 'finance.entry.created')).toHaveLength(37);
  });

  it('(b) the search box "finance.entry.owner_notified": only the "Owner is told" rows, 17 of them on fresh demo books', async () => {
    const page = await auditPage('q=finance.entry.owner_notified&pageSize=500');
    soft(page.total).toBe(17);
    soft(new Set(page.items.map((r) => r.rawAction))).toEqual(new Set(['finance.entry.owner_notified']));
  });

  it('(c) From 2026-07-01, To 2026-07-31: only rows of July (the demo rows carry the dates of their entries)', async () => {
    const page = await auditPage('from=2026-07-01&to=2026-07-31&pageSize=500');
    soft(page.total).toBeGreaterThan(0);
    soft(page.items.every((r) => r.at >= pkInstant('2026-07-01').toISOString() && r.at < pkInstant('2026-08-01').toISOString())).toBe(true);
    soft(new Set(page.items.map((r) => r.rawAction.split('.')[0]))).toEqual(new Set(['finance']));
  });
});

describe('step 3: the export (Director)', () => {
  it('confirm again first; then the CSV with the exact watermark, the header, one line per row and no secret; the export is logged', async () => {
    await forgetStepUp(DIRECTOR);
    const refused = await t.as(DIRECTOR).get(`${API}/audit/export`);
    soft([refused.status, refused.body.code]).toEqual([403, 'step_up_required']);
    await t.stepUp(DIRECTOR);
    const before = (await auditPage('pageSize=1')).total;
    const res = await t.as(DIRECTOR).get(`${API}/audit/export`).expect(200);
    soft(res.headers['content-disposition']).toBe('attachment; filename="audit-all-all-HIGHLY-CONFIDENTIAL.csv"');
    soft(res.headers['content-type']).toContain('text/csv');
    soft(res.text.charCodeAt(0), 'a byte-order mark').toBe(0xfeff);
    const lines = res.text.slice(1).split('\r\n');
    soft(lines[0]).toMatch(/^"HIGHLY CONFIDENTIAL, exported by ACV-0003 on 24 Nov 2026 12:\d\d \(Pakistan time\)"$/);
    soft(lines[1]).toBe(AUDIT_HEADER);
    const rows = parseCsv(res.text.slice(1)).slice(2).filter((r) => r.length > 1);
    soft(rows.length, 'one line per audit row').toBe(before);
    soft(rows.length, 'fewer than the 500 of the large-export alert on fresh demo books').toBeLessThan(500);
    const at = rows.map((r) => r[1]);
    soft(at, 'newest first').toEqual([...at].sort().reverse());
    for (const secret of [TEST_PASSWORD, '$argon2', 'otpauth://']) soft(res.text.includes(secret), secret).toBe(false);
    soft(res.text, 'no ID card number').not.toMatch(/\b\d{5}-\d{7}-\d\b/);
    soft(res.text, 'no bank account number').not.toMatch(/\bPK\d{2}[A-Z]{4}\d{16}\b/);
    const newest = (await auditPage('pageSize=1')).items[0] as AuditRecordView;
    soft(newest).toMatchObject({ rawAction: 'audit.exported', action: 'export', empId: DIRECTOR });
    await drain();
  });
});

describe('step 4: Finance can neither open nor export the audit log', () => {
  it('both addresses answer the same 403, and the Director finds both under action "Blocked"', async () => {
    for (const path of ['/audit', '/audit/export']) {
      const r = await t.as(FINANCE).get(`${API}${path}`);
      soft([path, r.status, r.body]).toEqual([path, 403, FORBIDDEN]);
    }
    await drain();
    const blocked = await auditPage('action=denied&empId=ACV-0010&pageSize=50');
    const routes = blocked.items.map((r) => r.recordId);
    soft(routes).toEqual(expect.arrayContaining(['GET /api/v1/audit', 'GET /api/v1/audit/export']));
    soft(blocked.items.every((r) => r.outcome === 'denied')).toBe(true);
  });
});

// ============================================================================================================= settings

describe('step 5: a settings change with a reason (Director)', () => {
  it('alert rules never saved; Large export 500 to 600 with a reason; history and audit show old and new value and the reason', async () => {
    const record = await getJson<{ isDefault: boolean; version: string | null; updatedAt: string | null; values: Record<string, unknown> }>(DIRECTOR, '/settings/alert-rules');
    soft(record).toMatchObject({ isDefault: true, version: null, updatedAt: null });
    soft(record.values).toMatchObject({ largeExportRows: 500, salaryViewsPerHour: 5 });
    const short = await t.as(DIRECTOR).patch(`${API}/settings/alert-rules`).send({ reason: 'four', version: null, value: { largeExportRows: 600 } });
    soft(short.status, 'a reason of 4 characters is refused').toBe(400);
    await t.stepUp(DIRECTOR); // the alert rules are starred: the screen asks "Confirm it's you" before the save
    const saved = await t.as(DIRECTOR).patch(`${API}/settings/alert-rules`).send({ reason: 'Hand check: raise the export limit', version: null, value: { largeExportRows: 600 } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    soft(saved.body).toMatchObject({ isDefault: false, updatedBy: DIRECTOR, values: expect.objectContaining({ largeExportRows: 600 }) });
    const history = await getJson<{ items: Array<{ empId: string; reason: string; changes: Array<{ field: string; from: string; to: string }> }> }>(DIRECTOR, '/settings/alert-rules/history');
    soft(history.items[0]).toMatchObject({ empId: DIRECTOR, reason: 'Hand check: raise the export limit' });
    soft(history.items[0].changes).toEqual([{ field: 'Large export rows', from: '500', to: '600' }]);
    const row = (await auditPage('rawAction=settings.alert_rules.changed')).items[0];
    soft(row).toMatchObject({ module: 'Settings', action: 'edit', reason: 'Hand check: raise the export limit' });
    soft(row.changes).toEqual([{ field: 'Large export rows', from: '500', to: '600' }]);
  });
});

describe('step 6: someone else saved first (two browsers of the Director)', () => {
  it('window C, with the old version, is refused with the current values; nothing of C is saved; A restores 500', async () => {
    const windowC = await t.signIn(DIRECTOR, { userAgent: FIREFOX });
    const readBy = async (c: Client) => (await c.get(`${API}/settings/alert-rules`).expect(200)).body as { version: string };
    const seenByC = await readBy(windowC);
    const seenByA = await readBy(t.as(DIRECTOR));
    soft(seenByC.version).toBe(seenByA.version);
    await t.stepUp(DIRECTOR); // each window confirms for itself ("confirm again" belongs to one session)
    await t.stepUp(windowC);
    await t.as(DIRECTOR).patch(`${API}/settings/alert-rules`).send({ reason: 'Hand check: seven hundred', version: seenByA.version, value: { largeExportRows: 700 } }).expect(200);
    const conflict = await windowC.patch(`${API}/settings/alert-rules`).send({ reason: 'Hand check: salary limit', version: seenByC.version, value: { salaryViewsPerHour: 6 } });
    soft([conflict.status, conflict.body.code]).toEqual([409, 'version_conflict']);
    soft(conflict.body.values).toMatchObject({ largeExportRows: 700, salaryViewsPerHour: 5 });
    soft((await getJson<{ values: Record<string, unknown> }>(DIRECTOR, '/settings/alert-rules')).values).toMatchObject({ largeExportRows: 700, salaryViewsPerHour: 5 });
    const current = await readBy(t.as(DIRECTOR));
    await t.as(DIRECTOR).patch(`${API}/settings/alert-rules`).send({ reason: 'Hand check: restored', version: current.version, value: { largeExportRows: 500 } }).expect(200);
    await windowC.post(`${API}/auth/logout`).send({}).expect(200);
    await drain();
    // the new-device alert is about the Director: the CTO and the Owner get a notice, the Director does not
    const alert = await prisma.securityAlert.findFirst({ where: { kind: 'new_device' }, include: { employee: { select: { empId: true } } } });
    soft(alert?.employee.empId).toBe(DIRECTOR);
    const title = 'Security alert: Sign-in from a new device';
    soft((await bell(CTO)).map((i) => i.title)).toContain(title);
    // the Owner's bell: that alert, and one notice for each of the three changes of the alert rules (steps 5 and 6), nothing else
    const rulesTitle = 'The security alert rules were changed';
    const ownerTitles = (await bell(OWNER)).map((i) => i.title);
    soft(ownerTitles.filter((x) => x !== rulesTitle)).toEqual([title]);
    soft(ownerTitles.filter((x) => x === rulesTitle)).toHaveLength(3);
    soft((await bell(DIRECTOR)).filter((i) => !i.body?.endsWith('Sample notice (demo data).') && i.type === 'security_alert')).toEqual([]);
    // a security alert is always emailed: the Owner by the notification core, the CTO by the older alert mail (never twice)
    soft((await bell(CTO)).filter((i) => i.title === rulesTitle)).toHaveLength(3); // the three saved changes of steps 5 and 6
    soft(await emailRowOf(OWNER, title)).toEqual({ status: 'sent', note: null });
    soft(mailsTo(await addressOf(OWNER), `[Aceva] ${title}`)).toHaveLength(1);
    soft(await emailRowOf(CTO, title)).toEqual({ status: 'skipped', note: 'sent_by:activity.alert-mail' });
    soft(mailsTo(await addressOf(CTO), `[Aceva] ${title}`)).toEqual([]);
  });
});

describe('step 7: record-keeping minimums', () => {
  it('finance records below 10 years are refused by the server with below_policy_floor', async () => {
    const record = await getJson<{ version: string | null; values: Record<string, unknown> }>(DIRECTOR, '/settings/retention');
    soft(record.values).toMatchObject({ financeYears: 10 });
    const r = await t.as(DIRECTOR).patch(`${API}/settings/retention`).send({ reason: 'Hand check: shorter', version: record.version, value: { financeYears: 5 } });
    soft([r.status, r.body.code, r.body.field, r.body.floor]).toEqual([400, 'below_policy_floor', 'financeYears', 10]);
  });
});

describe('step 8: the Owner views only; the CTO does not see the finance sections', () => {
  it('the Owner sees every section, may change none (view_only); the Director cannot change the password rules either', async () => {
    const list = await getJson<Array<{ section: string; canView: boolean; canEdit: boolean }>>(OWNER, '/settings');
    soft(list).toHaveLength(18);
    soft(list.every((s) => s.canView && !s.canEdit)).toBe(true);
    for (const section of ['company', 'alert-rules']) {
      const record = await getJson<{ canEdit: boolean; version: string | null }>(OWNER, `/settings/${section}`);
      soft(record.canEdit, section).toBe(false);
      const r = await t.as(OWNER).patch(`${API}/settings/${section}`).send({ reason: 'Hand check: owner', version: record.version, value: section === 'company' ? { tradingName: 'X' } : { largeExportRows: 400 } });
      soft([r.status, r.body.code, r.body.message], section).toEqual([403, 'view_only', 'View only. The Director changes settings.']);
    }
    soft(await getJson(DIRECTOR, '/settings/security')).toMatchObject({ kind: 'view', canEdit: false });
    const refused = await t.as(DIRECTOR).patch(`${API}/settings/security`).send({ reason: 'Hand check: rules', version: null, value: { minLength: 12 } });
    soft([refused.status, refused.body.code]).toEqual([409, 'read_only_section']);
  });

  it('the CTO: no approval rules, currencies, finance year, chart of accounts, tax slabs or sales targets; approval limits answer 404', async () => {
    const list = await getJson<Array<{ section: string; canView: boolean }>>(CTO, '/settings');
    const seen = list.filter((s) => s.canView).map((s) => s.section);
    for (const hidden of ['approval-limits', 'currencies', 'finance-year', 'chart-of-accounts', 'account-roles', 'tax-slabs', 'sales']) soft(seen, hidden).not.toContain(hidden);
    soft(seen).toEqual(expect.arrayContaining(['company', 'alert-rules', 'retention', 'security', 'backups', 'sales-tools']));
    const r = await t.as(CTO).get(`${API}/settings/approval-limits`);
    soft([r.status, r.body]).toEqual([404, NOT_FOUND]);
  });
});

// ============================================================================================================= the bell

describe('step 9: the bell after steps 1 to 8', () => {
  it('the Director: the waiting demo entry and 2 unread demo notices, none from steps 1 to 8; the Owner has no demo notice', async () => {
    await drain();
    const director = await bell(DIRECTOR);
    soft(director.find((i) => i.title === `Journal entry ${waitingNumber} needs your approval`)).toMatchObject({ body: 'Prepared by Sana Malik.', read: false, link: '/approvals' });
    soft(director.filter((i) => i.title !== `Journal entry ${waitingNumber} needs your approval`).every((i) => i.body?.endsWith('Sample notice (demo data).'))).toBe(true);
    soft(director.filter((i) => !i.read)).toHaveLength(2);
    soft(await unread(DIRECTOR)).toBe(2);
    const owner = await bell(OWNER);
    soft(owner.some((i) => i.body?.endsWith('Sample notice (demo data).'))).toBe(false);
  });
});

describe('steps 10 and 11: a notice made by doing something', () => {
  const enter = async (amount: string, description: string) => {
    const r = await t.as(FINANCE).post(`${API}/journal-entries`).send({
      date: TODAY,
      description,
      lines: [
        { accountId: await accountId(t, '5200'), debit: amount },
        { accountId: await accountId(t, '1100'), credit: amount },
      ],
      submit: true,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body as { id: string; number: string; status: string };
  };

  it('10: Finance submits 10,000: after one round of the background work the Director has the notice, without an amount, and the mail; Finance gets nothing', async () => {
    const accounts = await getJson<Array<{ code: string; name: string }>>(FINANCE, '/accounts');
    soft(accounts.find((a) => a.code === '5200')?.name).toBe('Office expenses');
    soft(accounts.find((a) => a.code === '1100')?.name).toMatch(/^Bank: PKR/);
    const before = await unread(DIRECTOR);
    const financeBefore = (await bell(FINANCE)).length;
    t.mailer.clear();
    handEntry = await enter('10000.00', 'Hand check: bell');
    soft(handEntry.status).toBe('pending_approval');
    await drain();
    soft(await unread(DIRECTOR)).toBe(before + 1);
    const notice = (await bell(DIRECTOR)).find((i) => i.title === `Journal entry ${handEntry.number} needs your approval`)!;
    soft(notice).toMatchObject({ body: 'Prepared by Sana Malik.', link: '/approvals', essential: true, read: false });
    soft(`${notice.title} ${notice.body}`).not.toMatch(/10[,.]?000/);
    const mail = t.mailer.sent.filter((m) => m.to === 'bilal@acevatech.com' && m.subject.includes(handEntry.number));
    soft(mail).toHaveLength(1);
    soft(mail[0]?.subject).toBe(`[Aceva] Journal entry ${handEntry.number} needs your approval`);
    soft(mail[0]?.html, 'the notification core sends plain text only').toBeUndefined();
    soft(`${mail[0]?.subject} ${mail[0]?.text}`).not.toMatch(/10[,.]000|PKR/);
    soft(mail[0]?.text).toContain('Prepared by Sana Malik.');
    soft((await bell(FINANCE))).toHaveLength(financeBefore);
    const marked = await t.as(DIRECTOR).post(`${API}/notifications/read`).send({ ids: [notice.id] }).expect(200); // "click it"
    soft(marked.body).toEqual({ updated: 1 });
  });

  it('11: 600,000 is above the Owner limit (PKR 500,000): the Owner gets the information notice without an amount; both are then rejected', async () => {
    const settings = await getJson<{ ownerNotifyAbove: string }>(DIRECTOR, '/settings/finance');
    soft(Number(settings.ownerNotifyAbove)).toBe(500000);
    largeEntry = await enter('600000.00', 'Hand check: bell, large');
    await drain();
    soft((await bell(DIRECTOR)).map((i) => i.title)).toContain(`Journal entry ${largeEntry.number} needs your approval`);
    const owner = (await bell(OWNER)).find((i) => i.title.startsWith('For your information'));
    soft(owner).toMatchObject({ title: `For your information: entry ${largeEntry.number} is waiting for the Director`, body: 'A large entry. View only: the Director approves it.' });
    soft(`${owner?.title} ${owner?.body}`).not.toMatch(/600[,.]?000/);
    const ownerMail = mailsTo(await addressOf(OWNER), `[Aceva] ${owner?.title}`);
    soft(ownerMail, 'the Owner is mailed the same words').toHaveLength(1);
    soft(ownerMail[0]?.text).not.toMatch(/600[,.]?000|PKR/);
    soft((await bell(OWNER)).some((i) => i.title.includes(handEntry.number)), 'the small entry is not reported to the Owner').toBe(false);
    for (const entry of [handEntry, largeEntry]) {
      const r = await t.as(DIRECTOR).post(`${API}/journal-entries/${entry.id}/reject`).send({ reason: 'Hand check: not a real entry' });
      soft([r.status, r.body.status], entry.number).toEqual([200, 'rejected']);
    }
    await drain();
  });
});

describe('step 12: mark all read, and the preferences with locked switches', () => {
  it('Mark all read clears the count; the five locked types cannot be switched off; Task assigned can, and back on', async () => {
    await t.as(DIRECTOR).post(`${API}/notifications/read`).send({}).expect(200); // "Mark all read": no ids means all of mine
    soft(await unread(DIRECTOR)).toBe(0);
    type Prefs = { email: Record<string, boolean>; dailySummary: boolean };
    const prefs = () => getJson<Prefs>(DIRECTOR, '/notifications/prefs');
    soft(await prefs(), 'nothing saved yet: every email on, the daily summary on').toEqual({ email: {}, dailySummary: true });
    const locked = ['approval_waiting', 'extension_requested', 'leave_requested', 'payroll_ready', 'security_alert'];
    soft([...ESSENTIAL_NOTIFICATION_TYPES].sort()).toEqual(locked);
    // a PATCH sends both fields and replaces the whole choice
    await t.as(DIRECTOR).patch(`${API}/notifications/prefs`).send({ email: { task_assigned: false }, dailySummary: true }).expect(200);
    soft((await prefs()).email.task_assigned).toBe(false);
    for (const type of locked) {
      const refused = await t.as(DIRECTOR).patch(`${API}/notifications/prefs`).send({ email: { [type]: false }, dailySummary: true });
      soft([refused.status, refused.body.code, refused.body.types], type).toEqual([400, 'essential_notification', [type]]);
      soft([...((refused.body.essentialTypes ?? []) as string[])].sort(), type).toEqual(locked);
    }
    soft(await prefs(), 'a refused change saves nothing').toEqual({ email: { task_assigned: false }, dailySummary: true });
    await t.as(DIRECTOR).patch(`${API}/notifications/prefs`).send({ email: {}, dailySummary: true }).expect(200);
    soft(await prefs()).toEqual({ email: {}, dailySummary: true });
  });
});

// ============================================================================================================= backups

describe('step 13: the status and a backup now (Director)', () => {
  it('before: configured, not off-site, next run 02:00, the made-up runs: 8 of 30 daily, 1 of 12 monthly, one restore test (demo)', async () => {
    const s = await backupStatus();
    soft(s).toMatchObject({ configured: true, offsite: false, running: false, location: ROOT.replace(/\\/g, '/'), dailyCopies: 8, dailyKept: 30, monthlyCopies: 1, monthlyKept: 12, ok: false });
    soft(s.nextBackupAt).toBe(pkInstant('2026-11-25', 120).toISOString());
    soft(s.restoreTests).toHaveLength(1);
    soft(s.restoreTests[0].note).toMatch(/^Demo data/);
    soft(s.lastBackupAt, 'the newest made-up run is more than 26 hours old: "too old: no backup in time"').toBe(pkInstant('2026-11-23', 120).toISOString());
    soft(s.recent.every((r) => r.ok)).toBe(true);
  });

  it('Back up now: 202, then a new first line: succeeded, started by hand, monthly; 9 of 30 and 2 of 12; three files, no key in the manifest', async () => {
    const res = await t.as(DIRECTOR).post(`${API}/backups/run`).send({}).expect(202);
    const runId = res.body.runId as string;
    // the job the route made (background work is off in tests): park it and run its handler once
    await prisma.scheduledJob.updateMany({ where: { dedupeKey: `backup.manual:${runId}` }, data: { runAt: new Date('2100-01-01T00:00:00Z') } });
    const outcome = await t.app.get(BackupService).handleManualJob({ runId });
    expect(outcome).toMatchObject({ ok: true, status: 'succeeded' });
    const s = await backupStatus();
    soft(s.recent[0]).toMatchObject({ id: runId, trigger: 'manual', kind: 'monthly', status: 'succeeded', ok: true });
    soft(s.recent[0].sizeMb).toBeGreaterThan(0);
    soft([s.dailyCopies, s.monthlyCopies, s.ok]).toEqual([9, 2, true]);
    for (const folder of ['db', 'files', 'manifest']) soft(finished(folder), folder).toHaveLength(1);
    const manifestText = readFileSync(join(ROOT, 'manifest', finished('manifest')[0]), 'utf8');
    const manifest = JSON.parse(manifestText) as { keyId: string; database: { bytes: number; sha256: string }; files: { sha256: string }; audit: { headSeq: number | null; headHash: string | null } };
    soft(manifest.keyId, 'a key fingerprint').toMatch(/^[0-9a-f]+$/);
    soft(manifest.database.sha256).toMatch(/^[0-9a-f]{64}$/);
    soft(manifest.database.bytes).toBeGreaterThan(0);
    soft(manifest.audit.headSeq).toBeGreaterThan(0);
    soft(manifest.audit.headHash).toMatch(/^[0-9a-f]{64}$/);
    for (const key of [KEY.toString('base64'), KEY.toString('hex'), KEY.toString('base64url')]) soft(manifestText.includes(key), 'no key in the manifest').toBe(false);
    for (const folder of ['db', 'files']) soft(readFileSync(join(ROOT, folder, finished(folder)[0])).subarray(0, 5).toString('ascii'), `${folder} is encrypted`).toBe('ACVBK');
    await drain();
  }, 180_000);
});

describe('step 14: restore tests', () => {
  it('Check the newest copy now: an automatic result by "system" that passed, with the line the screen shows', async () => {
    const asked = await t.as(DIRECTOR).post(`${API}/backups/restore-tests/verify`).send({}).expect(202);
    soft(asked.body.jobId).toBeTruthy();
    await prisma.scheduledJob.updateMany({ where: { dedupeKey: asked.body.jobId as string }, data: { runAt: new Date('2100-01-01T00:00:00Z') } });
    const outcome = await t.app.get(RestoreTesterService).handleJob();
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ ok: true });
    const first = (await backupStatus()).restoreTests[0];
    soft(first).toMatchObject({ kind: 'automatic', by: 'system', ok: true });
    soft(checksText(first.checks!)).toMatch(/^Decrypted · checksum matches · \d+ entries in the database list · files match · not restored into a database$/);
    await drain();
  }, 180_000);

  it('Record a restore test: passed, 30 minutes, the note: recorded by the Director for the new copy, listed first', async () => {
    const r = await t.as(DIRECTOR).post(`${API}/backups/restore-tests`).send({ ok: true, durationMin: 30, note: 'Hand check on the demo database: no real restore was done' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    soft(r.body).toMatchObject({ kind: 'manual', by: DIRECTOR, ok: true, durationMin: 30 });
    soft((await backupStatus()).restoreTests[0]).toMatchObject({ kind: 'manual', by: DIRECTOR });
    const run = await prisma.backupRestoreTest.findFirstOrThrow({ where: { kind: 'manual' }, include: { run: true } });
    soft(run.run.target, 'the record is for the new real copy, not a made-up run').toBe('local');
    await drain();
  });
});

describe('step 15: who may not', () => {
  it('the Owner sees the status and may not run, check or record; Finance has no Settings and gets 403 on the status', async () => {
    soft((await backupStatus(OWNER)).configured).toBe(true);
    for (const path of ['/backups/run', '/backups/restore-tests/verify', '/backups/restore-tests']) {
      const r = await t.as(OWNER).post(`${API}${path}`).send(path === '/backups/restore-tests' ? { ok: true, durationMin: 1, note: 'owner' } : {});
      soft([path, r.status]).toEqual([path, 403]);
    }
    const r = await t.as(FINANCE).get(`${API}/backups/status`);
    soft([r.status, r.body]).toEqual([403, FORBIDDEN]);
    const me = await getJson<{ permissions: string[] }>(FINANCE, '/auth/me');
    soft(me.permissions, 'no Settings in the menu').not.toContain('settings.view');
    soft(me.permissions, 'no Audit log in the menu').not.toContain('audit.view');
    soft(await getJson(FINANCE, '/settings')).toEqual([]);
  });
});

describe.skipIf(!REAL_TOOLS)('step 16: the restore script, run as the sheet says (read only; skipped without the PostgreSQL programs)', () => {
  const backend = resolve(__dirname, '..');
  const run = (command: string, key: string): { code: number; out: string } => {
    const env = { ...process.env, DATABASE_URL: testDatabaseUrl(), BACKUP_ENCRYPTION_KEY: key, BACKUP_PG_RESTORE_PATH: 'D:\\PostgreSQL\\17\\bin' };
    try {
      return { code: 0, out: execSync(`npx tsx scripts/backup-restore.ts ${command} --dir "${ROOT}"`, { cwd: backend, env, encoding: 'utf8', stdio: 'pipe', timeout: 180_000 }) };
    } catch (error) {
      const e = error as { status?: number; stdout?: string };
      return { code: e.status ?? -1, out: e.stdout ?? '' };
    }
  };

  it('list shows the one real copy (the made-up runs have no files); verify prints OK lines and "The copy is good", exit 0', () => {
    const list = run('list', KEY.toString('base64'));
    soft(list.code, list.out).toBe(0);
    soft(list.out).toContain('Copies in the folder (newest first): 1');
    soft(list.out.split(/\r?\n/).filter((l) => /^ {2}[0-9a-f]{8} {2}2026-11-24 {2}monthly manual {4}database /.test(l)), list.out).toHaveLength(1);
    const verify = run('verify', KEY.toString('base64'));
    soft(verify.code, verify.out).toBe(0);
    soft(verify.out).toContain('Step 1: checking the copy');
    const ok = verify.out.split(/\r?\n/).filter((l) => /^ {2}OK {4} {2}/.test(l)).map((l) => l.trim().replace(/^OK\s+/, '').replace(/\d+ entries/, 'N entries'));
    soft(ok).toEqual([
      'the manifest can be read and agrees with the copy',
      'the database copy has the checksum recorded for it',
      'the database copy decrypts completely with this key (every chunk checked)',
      'the dump can be listed and holds the core tables (N entries)',
      'the files copy has the checksum recorded for it',
      'every uploaded file (1) is in the files copy with the right SHA-256',
    ]);
    soft(verify.out).not.toContain('FAILED');
    soft(verify.out).toContain('The copy is good: it can be restored with this key.');
  }, 400_000);

  it('with another key: "This copy was made with another key ..." and exit code 1', () => {
    const other = run('verify', randomBytes(32).toString('base64'));
    soft(other.code, other.out).toBe(1);
    soft(other.out).toContain('This copy was made with another key');
  }, 200_000);
});

// ============================================================================================================= home

describe('step 17: Home for each role', () => {
  const CARDS: Array<{ who: string; variant: string; keys: string[]; finance: boolean }> = [
    { who: OWNER, variant: 'executive', keys: ['team_kpis', 'oversight', 'payroll_stage', 'pipeline', 'security_alerts', 'online_now', 'billing', 'backup'], finance: true },
    { who: DIRECTOR, variant: 'director', keys: ['check_in', 'team_kpis', 'approvals', 'payroll_stage', 'pipeline', 'billing', 'team_today', 'my_sales_day'], finance: true },
    { who: CTO, variant: 'cto', keys: ['check_in', 'team_kpis', 'team_today', 'team_workload', 'review_queue', 'approvals', 'security_alerts', 'team_overdue', 'online_now', 'backup'], finance: false },
    { who: FINANCE, variant: 'finance', keys: ['check_in', 'my_tasks', 'payroll_stage', 'billing', 'leave_balance', 'announcements'], finance: true },
    { who: DEVELOPER, variant: 'employee', keys: ['check_in', 'my_tasks', 'leave_balance', 'my_scorecard', 'announcements', 'meetings'], finance: false },
  ];
  const MODULE_OF: Record<string, number> = { pipeline: 15, my_sales_day: 15, billing: 13, announcements: 14, meetings: 14 };

  it('each role gets the cards of the table; unbuilt modules say "Available when Module N is switched on"; no error and no amount', async () => {
    for (const c of CARDS) {
      const raw = await getJson<Record<string, unknown>>(c.who, '/dashboard/home');
      const home = homeDashboardViewSchema.parse(raw);
      soft(home.variant, c.who).toBe(c.variant);
      soft(home.widgets.map((w) => w.key), c.who).toEqual(c.keys);
      soft(home.widgets.filter((w) => w.state === 'error'), c.who).toEqual([]);
      for (const w of home.widgets) {
        if (MODULE_OF[w.key]) soft(w, `${c.who} ${w.key}`).toMatchObject({ state: 'unavailable', message: `Available when Module ${MODULE_OF[w.key]} is switched on` });
      }
      // ids and fingerprints are random hex and may hold any digits: they are masked before the amounts are looked for
      const text = JSON.stringify(raw).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{64}/g, 'x');
      for (const amount of ['240000', '240,000', '800000', '3520000', '3,520,000', '600000', '10000.00']) soft(text.includes(amount), `${c.who} shows ${amount}`).toBe(false);
      soft(text, c.who).not.toMatch(/"(salary|amount|amounts|net|netPay|gross|totals|totalBase|debit|credit|balanceDue)"/);
    }
  });

  it('the Owner: the whole company, the waiting licence entry (view only), no payroll run yet, the audit check passed', async () => {
    const owner = await homeOf(OWNER);
    soft((widgetOf(owner, 'team_kpis') as { data?: { scope?: string } }).data?.scope).toBe('company');
    const oversight = widgetOf(owner, 'oversight') as { state: string; data?: { items: Array<{ type: string; refNumber?: string }> } };
    soft(oversight.state).toBe('ok');
    soft(oversight.data?.items.filter((i) => i.type === 'journal_entry').map((i) => i.refNumber)).toEqual([waitingNumber]);
    const payroll = widgetOf(owner, 'payroll_stage') as { state: string; data?: { run: unknown } };
    soft(payroll.state === 'empty' || (payroll.state === 'ok' && payroll.data?.run === null), 'the screen says "No payroll runs yet."').toBe(true);
    soft((widgetOf(owner, 'security_alerts') as { data?: { chain?: { status: string } } }).data?.chain?.status).toBe('ok');
  });

  it('the scopes behind "People in my ..." and the finance cards: the same as Insights for the Owner, the Director and Finance; none for the CTO and the developer', async () => {
    soft((widgetOf(await homeOf(DIRECTOR), 'team_kpis') as { data?: { scope?: string } }).data?.scope).toBe('reporting_line');
    soft((widgetOf(await homeOf(CTO), 'team_kpis') as { data?: { scope?: string } }).data?.scope).toBe('team');
    for (const c of CARDS) {
      const me = await getJson<{ permissions: string[] }>(c.who, '/auth/me');
      soft(me.permissions.includes('insights.view'), c.who).toBe(c.finance);
      const r = await t.as(c.who).get(`${API}/insights/kpis?currency=PKR`);
      if (c.finance) {
        soft(r.status, c.who).toBe(200);
        soft((r.body as InsightKpisView).cash, c.who).toBe('3520000.00');
      } else soft(r.status, c.who).toBe(404);
    }
  });
});

describe('step 18: the CTO cannot open the audit log but sees its status', () => {
  it('the rows answer 403; the status says ok, the rows, the newest fingerprint, the age of the check and the waiting rows', async () => {
    const r = await t.as(CTO).get(`${API}/audit`);
    soft([r.status, r.body]).toEqual([403, FORBIDDEN]);
    const s = await integrity(CTO);
    soft(s).toMatchObject({ status: 'ok', ok: true });
    soft(s.headHash).toMatch(/^[0-9a-f]{64}$/);
    soft([typeof s.rows, typeof s.checkAgeHours, typeof s.waitingRows]).toEqual(['number', 'number', 'number']);
    const me = await getJson<{ permissions: string[] }>(CTO, '/auth/me');
    soft(me.permissions).not.toContain('audit.view');
  });
});

describe('after the steps: the large-export alert of step 3 (checked with the limit lowered)', () => {
  it('an audit export of at least "Large export" rows raises "Large export of employee data"', async () => {
    const current = await getJson<{ version: string }>(DIRECTOR, '/settings/alert-rules');
    await t.stepUp(DIRECTOR); // for the change of the alert rules and for the export
    await t.as(DIRECTOR).patch(`${API}/settings/alert-rules`).send({ reason: 'Hand check: test the large export alert', version: current.version, value: { largeExportRows: 10 } }).expect(200);
    await t.as(DIRECTOR).get(`${API}/audit/export`).expect(200);
    let alert = null;
    for (let i = 0; i < 20 && alert === null; i++) {
      await drain();
      alert = await prisma.securityAlert.findFirst({ where: { kind: 'large_export' } });
      if (alert === null) await new Promise((r) => setTimeout(r, 250));
    }
    soft(alert?.rule).toBe('Large export of employee data');
  });
});
