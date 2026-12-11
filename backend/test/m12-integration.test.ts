import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { ModulesContainer } from '@nestjs/core';
import {
  auditExportedDetailsSchema,
  auditIntegrityViewSchema,
  auditPageViewSchema,
  backupStatusViewSchema,
  homeDashboardViewSchema,
  notificationPrefsSchema,
  notificationUnreadCountViewSchema,
  notificationViewSchema,
  settingsBelowFloorBodySchema,
  settingsChangedAuditDetailsSchema,
  settingsEditInModuleBodySchema,
  settingsErrorCodeSchema,
  settingsHistoryViewSchema,
  settingsIndexItemViewSchema,
  settingsPatchRequestSchema,
  settingsRecordViewSchema,
  settingsValidationFailedBodySchema,
  settingsVersionConflictBodySchema,
  type SettingsIndexItemView,
} from '@aceva/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Actor } from '../src/access/access.types';
import { AuditService } from '../src/access/audit.service';
import { ApprovalsInbox } from '../src/approvals/approvals-inbox.service';
import { ActivitySummaryService } from '../src/activity/activity-summary.service';
import { AUDIT_ANCHOR_PROVIDER, type AuditAnchorProvider } from '../src/audit/audit-anchor';
import { AuditChainJobs } from '../src/audit/audit-chain.jobs';
import { AuditChainService } from '../src/audit/audit-chain.service';
import { AUDIT_LOG_COLUMNS, auditFieldsOf, type AuditLogSqlRow } from '../src/audit/audit-sql';
import { GENESIS_HASH, extendChain } from '../src/audit/rules/audit-chain';
import { BackupAuditAnchors } from '../src/backup/backup-audit-anchors';
import { keyIdOf } from '../src/backup/backup-crypto';
import { BackupJobs } from '../src/backup/backup-jobs.service';
import { BackupService } from '../src/backup/backup.service';
import { BACKUP_TARGET_TOKEN, DUMP_SOURCE, type DumpSource } from '../src/backup/backup.tokens';
import type { BackupTarget } from '../src/backup/backup-target';
import { buildManifest, parseManifest, serializeManifest } from '../src/backup/rules/backup-manifest';
import { backupObjectKey, manualJobKey, restoreTestJobKey } from '../src/backup/rules/backup-rules';
import { ENV } from '../src/config/config.module';
import type { Env } from '../src/config/env';
import { OutboxConsumerRunner } from '../src/events/outbox-consumer-runner.service';
import { OutboxDispatcher } from '../src/events/outbox-dispatcher.service';
import { OutboxService } from '../src/events/outbox.service';
import type { BackupRun, Prisma, PrismaClient } from '../src/generated/prisma/client';
import { JobRunner } from '../src/jobs/job-runner.service';
import { DailySummaryService } from '../src/notifications/daily-summary.service';
import { NotificationService } from '../src/notifications/notification.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { ScorecardMonthly } from '../src/performance/scorecard-monthly.service';
import { createTestApp, type TestApp } from './helpers/app';
import { deliverAll, makeNotices } from './helpers/notifications';
import { createTestPrisma, inRolledBackTransaction } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 12, the five parts together (audit log, settings, backups, notifications, home dashboards):
 *   1. one application: every Module 12 route exists exactly once, no route anywhere is registered twice, the static `/settings/...`
 *      routes of the other modules still answer, no outbox consumer, job type, job key, approval provider or provider is registered
 *      twice, and there is ONE audit anchor token;
 *   2. the contracts: the real answers of the Module 12 routes parse with the schemas of `@aceva/contracts` exactly as sent;
 *   3. the audit gap: every check also compares the chain with the copies the backups hold (the newest successful `backup_runs` row
 *      and the manifests in the backup folder), so a rewrite by the database owner, check rows removed, is still found.
 * The backup uses the real service and the real local target (a folder under TMP on drive D:) with a made-up dump.
 */
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV = 'ACV-0006';
const SQA = 'ACV-0008';
const SALES = 'ACV-0009';
const FINANCE = 'ACV-0010';
const API = '/api/v1';

type Tx = Prisma.TransactionClient;

const fakeDump: DumpSource = {
  start: () => {
    const stream = new PassThrough();
    stream.end(randomBytes(8_192));
    return { stream, done: Promise.resolve({ exitCode: 0 as const, stderr: '', durationMs: 1 }) };
  },
  version: async () => '17.0',
};

/** What every module registered while the application started (the real methods still run). */
const consumerSpy = vi.spyOn(OutboxDispatcher.prototype, 'register');
const readerSpy = vi.spyOn(OutboxConsumerRunner.prototype, 'register');
const jobSpy = vi.spyOn(JobRunner.prototype, 'register');
const approvalSpy = vi.spyOn(ApprovalsInbox.prototype, 'register');
const scheduleSpy = vi.spyOn(JobRunner.prototype, 'schedule');
const scheduleOnceSpy = vi.spyOn(JobRunner.prototype, 'scheduleOnce');
/** The job runner looks for due jobs every 30 seconds even when background work is off: here nothing may run by itself. */
vi.spyOn(JobRunner.prototype, 'tick').mockResolvedValue(0);

let t: TestApp;
let prisma: PrismaClient;
let chain: AuditChainService;
let audit: AuditService;
let backups: BackupService;
let env: Env;
let target: BackupTarget;
let ROOT = '';
const savedEnv: Record<string, string | undefined> = {};
const BACKUP_KEY = randomBytes(32);

async function actorOf(empId: string): Promise<Actor> {
  const person = await prisma.employee.findUniqueOrThrow({ where: { empId }, include: { role: true, level: true } });
  return { id: person.id, empId: person.empId, fullName: person.fullName, levelNumber: person.level.number, roleKey: person.role.key };
}

const get = (who: string, url: string) => t.as(who).get(`${API}${url}`);

/** A real backup made by the service (made-up dump, real encryption, real local folder). Returns the run row. */
async function backupNow(): Promise<BackupRun> {
  const outcome = await backups.run('daily', 'manual', await actorOf(DIRECTOR));
  expect(outcome.ok).toBe(true);
  return prisma.backupRun.findUniqueOrThrow({ where: { id: outcome.runId } });
}

async function textOf(key: string): Promise<string> {
  const parts: Buffer[] = [];
  for await (const piece of await target.get(key)) parts.push(Buffer.from(piece));
  return Buffer.concat(parts).toString('utf8');
}

beforeAll(async () => {
  ROOT = mkdtempSync(join(tmpdir(), 'aceva-integration-m12-'));
  if (/^[cC]:/.test(resolve(ROOT))) throw new Error('This test writes backups only under drive D:. Run it with TMP and TEMP set to D:/aceva-work/scratch/tmp');
  for (const name of ['BACKUP_ENABLED', 'BACKUP_TARGET', 'BACKUP_LOCAL_DIR', 'BACKUP_ENCRYPTION_KEY', 'BACKUP_ENCRYPTION_KEY_ID']) savedEnv[name] = process.env[name];
  process.env.BACKUP_ENABLED = 'true';
  process.env.BACKUP_TARGET = 'local';
  process.env.BACKUP_LOCAL_DIR = ROOT;
  process.env.BACKUP_ENCRYPTION_KEY = BACKUP_KEY.toString('base64');
  process.env.BACKUP_ENCRYPTION_KEY_ID = 'it1';
  t = await createTestApp({ overrides: [{ provide: DUMP_SOURCE, useValue: fakeDump }] });
  await t.signInAll();
  prisma = createTestPrisma();
  chain = t.app.get(AuditChainService);
  audit = t.app.get(AuditService);
  backups = t.app.get(BackupService);
  env = t.app.get<Env>(ENV);
  target = t.app.get<BackupTarget>(BACKUP_TARGET_TOKEN);
}, 240_000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  vi.restoreAllMocks();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await resetTestDatabase();
}, 120_000);

// ------------------------------------------------------------------------------------------------------ 1. one application

interface RouteEntry {
  path: string;
  method: string;
}

/** Every route Express holds, one entry per verb. */
function routeTable(): RouteEntry[] {
  const instance = t.app.getHttpAdapter().getInstance() as { router?: { stack?: unknown[] }; _router?: { stack?: unknown[] } };
  const stack = (instance.router?.stack ?? instance._router?.stack ?? []) as Array<{ route?: { path: string; methods: Record<string, boolean> } }>;
  return stack.flatMap((layer) => (layer.route ? Object.keys(layer.route.methods).filter((m) => layer.route!.methods[m]).map((m) => ({ path: layer.route!.path, method: m.toUpperCase() })) : []));
}

const M12_ROUTES = [
  'GET /audit',
  'GET /audit/integrity',
  'GET /audit/export',
  'GET /settings',
  'GET /settings/:section',
  'GET /settings/:section/history',
  'PATCH /settings/:section',
  'GET /backups/status',
  'POST /backups/run',
  'POST /backups/restore-tests',
  'POST /backups/restore-tests/verify',
  'GET /notifications',
  'GET /notifications/unread-count',
  'POST /notifications/read',
  'GET /notifications/prefs',
  'PATCH /notifications/prefs',
  'GET /dashboard/home',
];

describe('the five parts of Module 12 in one application', () => {
  it('every Module 12 route exists exactly once, nothing else hides under their prefixes, and no route anywhere is registered twice', () => {
    const table = routeTable().map((r) => `${r.method} ${r.path.replace(API, '')}`);
    for (const route of M12_ROUTES) expect(table.filter((r) => r === route), route).toHaveLength(1);
    const underOurPrefixes = table.filter((r) => /^\w+ \/(audit|backups|notifications|dashboard)(\/|$)/.test(r));
    expect([...underOurPrefixes].sort()).toEqual(M12_ROUTES.filter((r) => !r.includes('/settings')).sort());
    const generic = table.filter((r) => /^\w+ \/settings(\/:section(\/history)?)?$/.test(r));
    expect([...generic].sort()).toEqual(M12_ROUTES.filter((r) => r.includes(' /settings')).sort());
    const twice = table.filter((r, i) => table.indexOf(r) !== i);
    expect(twice).toEqual([]);
  });

  it('the static /settings routes of the other modules still answer with their own data, next to the generic ones', async () => {
    for (const path of ['/settings/finance', '/settings/work-schedule', '/settings/office-networks', '/settings/leave-entitlements?year=2027', '/settings/tax-slabs', '/settings/score-weights', '/settings/task-sizes', '/settings/modules/notifications']) {
      const res = await get(DIRECTOR, path).expect(200);
      expect(res.body, path).not.toHaveProperty('kind');
    }
    expect((await get(DIRECTOR, '/settings/company').expect(200)).body).toMatchObject({ kind: 'stored', section: 'company' });
  });

  it('outbox consumers, job types and approval providers are registered once each (the job runner would silently overwrite a second one)', () => {
    const consumers = consumerSpy.mock.calls.map((c) => c[0].name);
    expect(new Set(consumers).size).toBe(consumers.length);
    for (const name of ['tasks.mail', 'performance.mail', 'activity.auth', 'activity.alert-mail']) expect(consumers).toContain(name);
    expect(consumers.filter((name) => name.startsWith('notifications.'))).toEqual([]); // the older design's two consumers are gone
    // the readers of the outbox runner: the three that make notices, each once, and no name twice among all readers
    const readers = readerSpy.mock.calls.map((c) => c[0].name);
    expect(new Set(readers).size).toBe(readers.length);
    for (const name of ['notifications', 'm12-notifications', 'comms-notifications']) expect(readers.filter((r) => r === name), name).toHaveLength(1);
    const jobs = jobSpy.mock.calls.map((c) => c[0]);
    expect([...jobs].sort()).toEqual([...new Set(jobs)].sort());
    for (const type of ['audit.chain', 'audit.chain_check', 'backup.nightly', 'backup.manual', 'backup.restore_test', 'notifications.daily_summary']) expect(jobs).toContain(type);
    const handlers = (t.app.get(JobRunner) as unknown as { handlers: Map<string, unknown> }).handlers;
    expect(handlers.size).toBe(jobs.length);
    const approvals = approvalSpy.mock.calls.map((c) => c[0].key);
    expect([...approvals].sort()).toEqual(['attendance_corrections', 'journal', 'leave', 'month_close', 'payroll', 'performance', 'sales', 'tasks']);
  });

  it('no job key is shared by two job types (a shared key would re-arm the other job)', async () => {
    scheduleSpy.mockClear();
    scheduleOnceSpy.mockClear();
    await t.app.get(AuditChainJobs).ensureChainJob();
    await t.app.get(AuditChainJobs).ensureCheckJobs();
    await t.app.get(BackupJobs).ensureScheduled();
    await t.app.get(DailySummaryService).ensureScheduled();
    await t.app.get(ActivitySummaryService).ensureScheduled();
    await t.app.get(ScorecardMonthly).ensureScheduled();
    const typesOfKey = new Map<string, Set<string>>();
    for (const [type, key] of [...scheduleSpy.mock.calls, ...scheduleOnceSpy.mock.calls] as unknown as Array<[string, string]>) {
      typesOfKey.set(key, (typesOfKey.get(key) ?? new Set()).add(type));
    }
    expect(typesOfKey.size).toBeGreaterThanOrEqual(5);
    for (const [key, types] of typesOfKey) expect([...types], key).toHaveLength(1);
    // the keys made on demand do not collide with the nightly ones either
    for (const key of [manualJobKey(randomUUID()), restoreTestJobKey('2026-11')]) expect(typesOfKey.has(key), key).toBe(false);
    const rows = await prisma.scheduledJob.findMany({ select: { type: true, dedupeKey: true } });
    for (const row of rows) {
      const used = typesOfKey.get(row.dedupeKey);
      if (used) expect([...used], row.dedupeKey).toEqual([row.type]);
    }
    // nothing may run later by itself
    await prisma.scheduledJob.updateMany({ where: { status: 'pending' }, data: { runAt: new Date('2100-01-01T00:00:00Z') } });
  });

  it('every provider and controller is made once (no class provided by two modules), and one module provides the one audit anchor', () => {
    const modules = [...t.app.get(ModulesContainer).values()];
    const instances = new Map<string, Set<object>>();
    let anchorProviders = 0;
    // Compared as classes, not as names: Finance's ledger accounts (`/accounts`) and the employee login accounts (`/login-accounts`)
    // are two different classes that share the name AccountsController. A route used twice is caught by the first test.
    const controllers: unknown[] = [];
    for (const mod of modules) {
      for (const [token, wrapper] of mod.providers) {
        if (token === AUDIT_ANCHOR_PROVIDER) anchorProviders += 1;
        const cls = wrapper.token;
        if (typeof cls !== 'function' || !wrapper.instance || typeof wrapper.instance !== 'object') continue;
        // Nest gives every module its own copy of these: the module class itself and ModuleRef.
        if (cls === mod.metatype || cls.name === 'ModuleRef') continue;
        instances.set(cls.name, (instances.get(cls.name) ?? new Set()).add(wrapper.instance as object));
      }
      for (const wrapper of mod.controllers.values()) controllers.push(wrapper.metatype);
    }
    const duplicated = [...instances].filter(([, set]) => set.size > 1).map(([name, set]) => `${name} x${set.size}`);
    expect(duplicated).toEqual([]);
    expect(instances.size).toBeGreaterThan(100);
    expect(controllers.length).toBeGreaterThan(50);
    expect(controllers.filter((c, i) => controllers.indexOf(c) !== i).map((c) => (c as { name: string }).name)).toEqual([]);
    expect(anchorProviders).toBe(1);
  });
});

// ------------------------------------------------------------------------------------------------------ 2. the contracts

describe('the real answers fit the contracts', () => {
  it('GET /audit and GET /audit/integrity, before the first check and after one, with chained and unchained rows', async () => {
    const before = await get(DIRECTOR, '/audit/integrity').expect(200);
    expect(auditIntegrityViewSchema.parse(before.body).status).toBe('never_checked');
    await chain.chainPending();
    await audit.record({ actorId: null, action: 'test.integration.probe', targetType: 'probe', targetId: 'unchained' });
    for (const who of [DIRECTOR, OWNER]) {
      const page = auditPageViewSchema.parse((await get(who, '/audit?pageSize=500').expect(200)).body);
      expect(page.total).toBe(page.items.length);
      expect(page.items.some((r) => r.seq !== null)).toBe(true);
      expect(page.items.some((r) => r.seq === null)).toBe(true);
    }
    expect(auditPageViewSchema.parse((await get(DIRECTOR, '/audit?outcome=denied&pageSize=3').expect(200)).body).pageSize).toBe(3);
    await chain.chainPending();
    await chain.verify('manual');
    for (const who of [DIRECTOR, OWNER, CTO]) expect(auditIntegrityViewSchema.parse((await get(who, '/audit/integrity').expect(200)).body).status).toBe('ok');
  });

  it('audit.exported stores the closed filters, never the search text or a record number, and fits its contract', async () => {
    await t.stepUp(DIRECTOR);
    const recordId = randomUUID();
    await get(DIRECTOR, `/audit/export?module=Access&outcome=success&empId=${DIRECTOR}&from=2026-01-01&q=Ayesha+Malik&recordId=${recordId}`).expect(200);
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: 'audit.exported' }, orderBy: { occurredAt: 'desc' } });
    expect(auditExportedDetailsSchema.parse(row.details)).toEqual({ format: 'csv', rows: 0, module: 'Access', outcome: 'success', empId: DIRECTOR, from: '2026-01-01', textFilter: true, recordIdFilter: true });
    expect(JSON.stringify(row.details)).not.toMatch(/Ayesha|Malik/);
    expect(JSON.stringify(row.details)).not.toContain(recordId);
  });

  it('GET /settings and GET /settings/:section for the Director, the Owner and the CTO, before and after a change, and the history', async () => {
    const owned = ['task-sizes', 'score-weights', 'tax-slabs']; // answered by their own module's route, which has its own shape
    const checkAll = async () => {
      for (const who of [DIRECTOR, OWNER, CTO]) {
        const index = (await get(who, '/settings').expect(200)).body as SettingsIndexItemView[];
        for (const item of index) expect(() => settingsIndexItemViewSchema.parse(item), `${who} ${item.section}`).not.toThrow();
        expect(index.length).toBeGreaterThan(8);
        for (const item of index.filter((i) => !owned.includes(i.section))) {
          const record = (await get(who, `/settings/${item.section}`).expect(200)).body;
          expect(() => settingsRecordViewSchema.parse(record), `${who} ${item.section}: ${JSON.stringify(record)}`).not.toThrow();
          const history = (await get(who, `/settings/${item.section}/history?limit=50`).expect(200)).body;
          expect(() => settingsHistoryViewSchema.parse(history), `${who} history ${item.section}`).not.toThrow();
        }
      }
    };
    await checkAll();
    expect(((await get(OWNER, '/settings').expect(200)).body as SettingsIndexItemView[]).map((i) => i.section)).toContain('sales');
    await t.stepUp(DIRECTOR); // the alert rules are starred

    for (const [section, value] of [
      ['company', { tradingName: 'Aceva Tech', ntn: '8834521-6', secpNumber: 'CUIN 0187/342', phone: '+92 25 4711 200', website: 'https://acevatech.com/about' }],
      ['alert-rules', { largeExportRows: 900, financeAttempts: 500 }],
      ['retention', { actionsYears: 4 }],
    ] as const) {
      const before = (await get(DIRECTOR, `/settings/${section}`).expect(200)).body as { version: string | null };
      const body = { reason: 'Integration check of the contract', version: before.version, value };
      expect(() => settingsPatchRequestSchema.parse(body)).not.toThrow();
      const saved = (await t.as(DIRECTOR).patch(`${API}/settings/${section}`).send(body).expect(200)).body;
      expect(() => settingsRecordViewSchema.parse(saved), JSON.stringify(saved)).not.toThrow();
      const again = (await t.as(DIRECTOR).patch(`${API}/settings/${section}`).send({ ...body, version: saved.version, value: section === 'company' ? { phone: '(025) 4711-201' } : section === 'retention' ? { actionsYears: 5 } : { largeExportRows: 800 } }).expect(200)).body;
      expect(() => settingsRecordViewSchema.parse(again)).not.toThrow();
      const row = await prisma.auditLog.findFirstOrThrow({ where: { action: `settings.${section.replace('-', '_')}.changed` }, orderBy: { occurredAt: 'desc' } });
      expect(() => settingsChangedAuditDetailsSchema.parse(row.details), JSON.stringify(row.details)).not.toThrow();
    }
    await checkAll();
  }, 120_000);

  it('every refusal of the settings routes has its documented code and shape', async () => {
    const version = (await get(DIRECTOR, '/settings/retention').expect(200)).body.version as string;
    const send = (section: string, body: Record<string, unknown>, who: string = DIRECTOR) => t.as(who).patch(`${API}/settings/${section}`).send(body);
    const base = { reason: 'Integration check of a refusal', version };
    const conflict = await send('retention', { ...base, version: null, value: { actionsYears: 7 } }).expect(409);
    expect(settingsVersionConflictBodySchema.parse(conflict.body).version).toBe(version);
    expect(settingsBelowFloorBodySchema.parse((await send('retention', { ...base, value: { financeYears: 9 } }).expect(400)).body)).toMatchObject({ field: 'financeYears', floor: 10 });
    const current = (await get(DIRECTOR, '/settings/retention').expect(200)).body.values as { actionsYears: number };
    const codes: Array<[string, number, Promise<{ body: { code: string }; status: number }>]> = [
      ['nothing_changed', 400, send('retention', { ...base, value: { actionsYears: current.actionsYears } }).then((r) => r)],
      ['validation_failed', 400, send('retention', { ...base, values: { actionsYears: 7 } }).then((r) => r)],
      ['edit_in_module', 409, send('holidays', { ...base, value: { x: 1 } }).then((r) => r)],
      ['read_only_section', 409, send('security', { ...base, value: { minLength: 6 } }).then((r) => r)],
      ['view_only', 403, send('retention', { ...base, value: { actionsYears: 7 } }, OWNER).then((r) => r)],
    ];
    for (const [code, status, request] of codes) {
      const res = await request;
      expect([res.status, res.body.code], code).toEqual([status, code]);
      expect(settingsErrorCodeSchema.options).toContain(res.body.code);
      if (code === 'validation_failed') expect(() => settingsValidationFailedBodySchema.parse(res.body)).not.toThrow();
      if (code === 'edit_in_module') expect(() => settingsEditInModuleBodySchema.parse(res.body)).not.toThrow();
    }
  });

  it('GET /backups/status, empty and with a run and a restore test', async () => {
    expect(backupStatusViewSchema.parse((await get(CTO, '/backups/status').expect(200)).body)).toMatchObject({ configured: true, offsite: false, recent: [] });
    const run = await backupNow();
    await t.as(DIRECTOR).post(`${API}/backups/restore-tests`).send({ runId: run.id, ok: true, durationMin: 12, note: 'Restored on the test server and opened the screens' }).expect(201);
    for (const who of [DIRECTOR, OWNER, CTO]) {
      const view = backupStatusViewSchema.parse((await get(who, '/backups/status').expect(200)).body);
      expect(view.recent[0]).toMatchObject({ id: run.id, status: 'succeeded' });
      expect(view.lastRestoreTest).toMatchObject({ by: DIRECTOR, kind: 'manual' });
    }
  });

  it('GET /notifications, /notifications/unread-count and /notifications/prefs, with real notices', async () => {
    await makeNotices(t); // the readers start here
    const director = await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR }, select: { id: true } });
    await t.app.get(PrismaService).$transaction((tx) => t.app.get(NotificationService).create(tx, { recipientId: director.id, type: 'security_alert', title: 'A check of the integration test', body: 'One line', link: '/audit', dedupeKey: 'it-notice-1' }));
    // and a real event becomes a notice through Module 12's reader
    await t.app.get(OutboxService).emit({ type: 'backup.completed', actor: 'system', payload: { kind: 'daily', ok: false, copiesKept: 1 } });
    await deliverAll(t);
    for (const who of [DIRECTOR, OWNER, CTO, DEV, FINANCE]) {
      const list = (await get(who, '/notifications').expect(200)).body as unknown[];
      const items = list.map((item) => notificationViewSchema.strict().parse(item));
      const count = notificationUnreadCountViewSchema.parse((await get(who, '/notifications/unread-count').expect(200)).body);
      expect(items.length).toBeLessThan(100); // the list holds the newest 100: below that the two numbers must agree
      expect(count.count, who).toBe(items.filter((i) => !i.read).length);
      expect(items.every((i) => i.empId === who), who).toBe(true);
      notificationPrefsSchema.parse((await get(who, '/notifications/prefs').expect(200)).body);
    }
    const directorList = (await get(DIRECTOR, '/notifications').expect(200)).body as Array<{ title: string }>;
    expect(directorList.map((i) => i.title)).toEqual(expect.arrayContaining(['A check of the integration test', 'A backup failed']));
    const saved = await t.as(DEV).patch(`${API}/notifications/prefs`).send({ email: { task_assigned: false }, dailySummary: true }).expect(200);
    expect(notificationPrefsSchema.parse(saved.body)).toEqual({ email: { task_assigned: false }, dailySummary: true });
    expect((await t.as(DIRECTOR).post(`${API}/notifications/read`).send({}).expect(200)).body.updated).toBeGreaterThan(0);
    expect((await get(DIRECTOR, '/notifications/unread-count').expect(200)).body).toEqual({ count: 0 });
  });

  it('GET /dashboard/home for every variant (Owner, Director, CTO, Sales, Finance, developer, SQA): the whole answer, no amount in it', async () => {
    const variants = new Set<string>();
    for (const who of [OWNER, DIRECTOR, CTO, SALES, FINANCE, DEV, SQA]) {
      const res = await get(who, '/dashboard/home').expect(200);
      const home = homeDashboardViewSchema.parse(res.body);
      variants.add(home.variant);
      expect(home.widgets.filter((w) => w.state === 'error'), who).toEqual([]);
      expect(res.text, who).not.toMatch(/"totals"|"net"|"amount"|"salary"/);
    }
    expect([...variants].sort()).toEqual(['cto', 'director', 'employee', 'executive', 'finance', 'sales']);
  });
});

// ------------------------------------------------------------------------------------------------------ 3. the audit gap

describe('the audit check also compares the chain with the copies the backups hold', () => {
  let run: BackupRun;
  let headSeq = 0;
  let manifestHash = '';

  /**
   * Tampers as the database OWNER inside a transaction that is rolled back (the guards are switched off inside it, DDL is
   * transactional), removes every earlier check row (so the previous-check anchor is gone), then runs the real check there.
   */
  async function checkAfterTampering(change: (tx: Tx) => Promise<void>) {
    return inRolledBackTransaction(prisma, async (tx) => {
      for (const sql of [
        'ALTER TABLE audit_log DISABLE TRIGGER audit_log_insert_only',
        'ALTER TABLE audit_chain DISABLE TRIGGER audit_chain_insert_only',
        'ALTER TABLE audit_integrity_checks DISABLE TRIGGER audit_integrity_checks_insert_only',
        'ALTER TABLE backup_runs DISABLE TRIGGER backup_runs_guard_update',
      ]) await tx.$executeRawUnsafe(sql);
      await change(tx);
      await tx.$executeRawUnsafe('DELETE FROM audit_integrity_checks');
      const result = await chain.verify('manual', { db: tx });
      const checks = await tx.auditIntegrityCheck.findMany();
      return { result, checks };
    });
  }

  /** Changes the row at `seq` and re-computes every link from there to the end, so the chain is internally perfect. */
  async function rewriteFrom(tx: Tx, seq: number): Promise<void> {
    const [entry] = await tx.$queryRaw<Array<{ audit_id: string }>>`SELECT audit_id FROM audit_chain WHERE seq = ${seq}::int`;
    await tx.$executeRawUnsafe(`UPDATE audit_log SET reason = 'rewritten history' WHERE id = $1::uuid`, entry.audit_id);
    const [before] = await tx.$queryRaw<Array<{ hash: string }>>`SELECT hash FROM audit_chain WHERE seq = ${seq - 1}::int`;
    const rows = await tx.$queryRaw<AuditLogSqlRow[]>`SELECT ${AUDIT_LOG_COLUMNS} FROM audit_chain c JOIN audit_log l ON l.id = c.audit_id WHERE c.seq >= ${seq}::int ORDER BY c.seq`;
    for (const e of extendChain({ seq: seq - 1, hash: before?.hash ?? GENESIS_HASH }, rows.map(auditFieldsOf))) {
      await tx.$executeRawUnsafe(`UPDATE audit_chain SET prev_hash = $1, hash = $2 WHERE seq = $3::int`, e.prevHash, e.hash, e.seq);
    }
  }

  /** The database owner also rewrites the copies kept in the database (the `backup_runs` rows). */
  const rewriteRunRows = (tx: Tx) => tx.$executeRawUnsafe('UPDATE backup_runs r SET audit_head_hash = c.hash FROM audit_chain c WHERE c.seq = r.audit_head_seq');

  async function withoutManifests<T>(work: () => Promise<T>): Promise<T> {
    env.BACKUP_ENABLED = false;
    try {
      return await work();
    } finally {
      env.BACKUP_ENABLED = true;
    }
  }

  beforeAll(async () => {
    await audit.record({ actorId: null, action: 'test.integration.probe', targetType: 'probe', targetId: 'before-the-backup' });
    await audit.record({ actorId: null, action: 'test.integration.probe', targetType: 'probe', targetId: 'before-the-backup-2' });
    await audit.record({ actorId: null, action: 'test.integration.probe', targetType: 'probe', targetId: 'before-the-backup-3' });
    t.clock.advance(1000);
    run = await backupNow();
    headSeq = run.auditHeadSeq!;
    manifestHash = parseManifest(await textOf(run.manifestRef!)).audit.headHash!;
    for (let i = 0; i < 4; i++) await audit.record({ actorId: null, action: 'test.integration.probe', targetType: 'probe', targetId: `after-the-backup-${i}` });
    await chain.chainPending();
  });

  it('the backup manifest and row hold the head the one anchor gives; a clean chain that has grown since is ok', async () => {
    expect(run.auditHeadHash).toBe(manifestHash);
    expect((await prisma.auditChainRow.findUniqueOrThrow({ where: { seq: headSeq } })).hash).toBe(manifestHash);
    const anchor = await t.app.get<AuditAnchorProvider>(AUDIT_ANCHOR_PROVIDER).head();
    expect(anchor!.headSeq!).toBeGreaterThan(headSeq);
    expect(anchor!.rows).toBe(anchor!.headSeq);
    const { result, checks } = await checkAfterTampering(async () => undefined);
    expect(result).toMatchObject({ ok: true, reason: null, anchor: { source: 'backup', headSeq } });
    expect(result.rows).toBeGreaterThan(headSeq);
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ ok: true, anchorSource: 'backup', anchorSeq: headSeq, anchorHash: manifestHash });
  });

  it('history rewritten before the backup and re-hashed, every check row removed: found by the backup (without it the check passes)', async () => {
    const from = headSeq - 2;
    const source = t.app.get(BackupAuditAnchors);
    const blind = vi.spyOn(source, 'outsideAnchors').mockResolvedValueOnce([]);
    expect((await checkAfterTampering((tx) => rewriteFrom(tx, from))).result.ok, 'without the backup copies nothing is left to compare with').toBe(true);
    blind.mockRestore();
    const { result, checks } = await checkAfterTampering((tx) => rewriteFrom(tx, from));
    expect(result).toMatchObject({ ok: false, reason: 'anchor_mismatch', anchor: { source: 'backup' } });
    expect(result.brokenAtSeq!).toBeGreaterThanOrEqual(from);
    expect(result.brokenAtSeq!).toBeLessThanOrEqual(headSeq);
    expect(checks[0]).toMatchObject({ ok: false, reason: 'anchor_mismatch', anchorSource: 'backup' });
  });

  it('rewriting the backup_runs rows as well does not hide it: the manifests, files outside the database, still hold the old head', async () => {
    const attack = async (tx: Tx) => {
      await rewriteFrom(tx, headSeq - 2);
      await rewriteRunRows(tx);
    };
    expect((await withoutManifests(() => checkAfterTampering(attack))).result.ok, 'the database copies alone were rewritten too').toBe(true);
    const { result } = await checkAfterTampering(attack);
    expect(result).toMatchObject({ ok: false, reason: 'anchor_mismatch', anchor: { source: 'backup' } });
    expect(result.brokenAtSeq!).toBeLessThanOrEqual(headSeq);
  });

  it('the chain cut off below the backed-up head is truncated', async () => {
    const { result } = await checkAfterTampering(async (tx) => {
      await tx.$executeRawUnsafe(`DELETE FROM audit_chain WHERE seq > $1::int`, headSeq - 2);
    });
    expect(result).toMatchObject({ ok: false, reason: 'truncated', brokenAtSeq: headSeq - 2, anchor: { source: 'backup' } });
  });

  it('a made-up demo row and a damaged manifest file are not copies of this log', async () => {
    await target.put(backupObjectKey('manifest', randomUUID(), new Date(t.clock.now().getTime() + 3_600_000)), Readable.from([Buffer.from('{"not":"a manifest"}')], { objectMode: false }));
    const director = await actorOf(DIRECTOR);
    const { result } = await checkAfterTampering(async (tx) => {
      const id = randomUUID();
      await tx.backupRun.create({
        data: {
          id, trigger: 'manual', status: 'succeeded', target: 'demo', startedAt: new Date(t.clock.now().getTime() + 86_400_000), finishedAt: new Date(t.clock.now().getTime() + 86_400_000),
          triggeredBy: director.id, dedupeKey: manualJobKey(id), dbRef: 'demo/db', dbSha256: 'a'.repeat(64), keyId: 'demo', auditHeadSeq: 3, auditHeadHash: 'b'.repeat(64),
        },
      });
    });
    expect(result).toMatchObject({ ok: true, reason: null });
  });

  it('a newer backup made AFTER the rewrite (it carries the new head) does not hide it: an older manifest still holds the old one', async () => {
    const { result } = await checkAfterTampering(async (tx) => {
      await rewriteFrom(tx, headSeq - 2);
      await rewriteRunRows(tx);
      // what the next backup of the rewritten log would write: its head, in a manifest newer than every other one
      const [head] = await tx.$queryRaw<Array<{ seq: number; hash: string }>>`SELECT seq, hash FROM audit_chain ORDER BY seq DESC LIMIT 1`;
      const id = randomUUID();
      const at = new Date(t.clock.now().getTime() + 7_200_000);
      const manifest = buildManifest({
        runId: id, kind: 'daily', trigger: 'manual', createdAt: at, keyId: keyIdOf(BACKUP_KEY), chunkBytes: 65_536,
        database: { objectKey: backupObjectKey('db', id, at), bytes: 1, plainBytes: 1, sha256: 'c'.repeat(64), pgDumpVersion: '17.0', schemaMigration: null },
        files: null,
        audit: { headSeq: head.seq, headHash: head.hash },
      });
      await target.put(backupObjectKey('manifest', id, at), Readable.from([Buffer.from(serializeManifest(manifest))], { objectMode: false }));
    });
    expect(result).toMatchObject({ ok: false, reason: 'anchor_mismatch', anchor: { source: 'backup' } });
    expect(result.brokenAtSeq!).toBeLessThanOrEqual(headSeq);
  });
});
