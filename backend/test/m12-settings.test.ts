import { settingsSecurityViewSchema } from '@aceva/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PermissionService } from '../src/access/permission.service';
import { AuditService } from '../src/access/audit.service';
import { ActivityAlertsService } from '../src/activity/activity-alerts.service';
import { ActivityRecorder } from '../src/activity/activity-recorder.service';
import { PASSWORD_HISTORY_DEPTH, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '../src/auth/password.service';
import { MAX_FAILED_PASSWORDS, RESET_LINK_MINUTES } from '../src/auth/auth.service';
import { FINANCE_IDLE_LIMIT_MS, IDLE_LIMIT_MS, MAX_SESSION_MS } from '../src/auth/session/session-limits';
import { OutboxDispatcher } from '../src/events/outbox-dispatcher.service';
import { NotificationDeliveryService } from '../src/notifications/notification-delivery.service';
import { NotificationService } from '../src/notifications/notification.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { COMPANY_DEFAULTS, ALERT_RULES_DEFAULTS, RETENTION_DEFAULTS } from '../src/settings-admin/rules/settings-schemas';
import { SETTINGS_SECTIONS, SETTINGS_SECTION_KEYS, getSection, sectionVisibleTo } from '../src/settings-admin/rules/settings-registry';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 12 settings: GET /settings, GET and PATCH /settings/:section, GET /settings/:section/history.
 * The Director changes, the Owner and the CTO only view, everyone else gets "not found"; one version per saved row (its updated_at);
 * every change is audited with before, after and the reason; the alert rules are the SAME rows Module 4 reads.
 */
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV = 'ACV-0006';
const SALES = 'ACV-0009';
const FINANCE = 'ACV-0010';
const API = '/api/v1';
const VIEW_ONLY = 'View only. The Director changes settings.';

const STORED = ['company', 'alert-rules', 'retention'];
const LINKED = ['schedule', 'holidays', 'leave-types', 'task-sizes', 'score-weights', 'approval-limits', 'currencies', 'finance-year', 'chart-of-accounts', 'account-roles', 'tax-slabs', 'backups', 'sales', 'sales-tools'];
/** Modules 15 and 16 are built: no section waits for a later module. */
const DEFERRED: string[] = [];
const CTO_SEES = ['company', 'schedule', 'holidays', 'leave-types', 'task-sizes', 'score-weights', 'security', 'alert-rules', 'retention', 'backups', 'sales-tools'];
const HIDDEN_FROM_CTO = ['approval-limits', 'currencies', 'finance-year', 'chart-of-accounts', 'account-roles', 'tax-slabs', 'sales'];
/** Section names that are also a static route of the module that owns the data: `GET /settings/<name>` is answered by that module. */
const OWNED_ELSEWHERE = ['task-sizes', 'score-weights', 'tax-slabs'];

let t: TestApp;
let prisma: PrismaClient;
let recorder: ActivityRecorder;
let dispatcher: OutboxDispatcher;

const read = (who: string | null, path: string) => t.as(who).get(`${API}${path}`);
const change = (who: string | null, section: string, body: unknown) => t.as(who).patch(`${API}/settings/${section}`).send(body as object);
const versionOf = async (section: string): Promise<string | null> => (await read(DIRECTOR, `/settings/${section}`).expect(200)).body.version;
const auditRows = (section: string) =>
  prisma.auditLog.findMany({ where: { action: `settings.${section.replace(/-/g, '_')}.changed` }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] });
const changedRows = () => prisma.auditLog.count({ where: { action: { startsWith: 'settings.', endsWith: '.changed' } } });
const storedRow = (section: string) => prisma.systemSetting.findUnique({ where: { section } });
/**
 * The alert rules are starred (security review M1): the Director confirms again before changing them. The groups that change them call
 * this first (a confirmation lasts 5 minutes); the "confirm again" tests below make it stale on purpose.
 */
const confirmDirector = () => t.stepUp(DIRECTOR);
const RULES_NOTICE = 'The security alert rules were changed';
const rulesNotices = () => prisma.notification.findMany({ where: { title: RULES_NOTICE }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { recipient: { select: { empId: true } }, deliveries: true } });
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    await recorder.flush();
    await dispatcher.tick();
  }
};

beforeAll(async () => {
  t = await createTestApp();
  await t.signInAll();
  prisma = createTestPrisma();
  recorder = t.app.get(ActivityRecorder);
  dispatcher = t.app.get(OutboxDispatcher);
}, 240000);
afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('who sees which section (decision A.8: not found, never forbidden)', () => {
  it('nobody is signed in: 401 on every settings route', async () => {
    await read(null, '/settings').expect(401);
    await read(null, '/settings/company').expect(401);
    await read(null, '/settings/company/history').expect(401);
    await change(null, 'company', { reason: 'No session at all', version: null, value: { legalName: 'Nobody Ltd' } }).expect(401);
  });

  it('the Director sees all 18 sections; only the three stored ones can be changed here', async () => {
    const list = (await read(DIRECTOR, '/settings').expect(200)).body as Array<{ section: string; kind: string; starred: boolean; canView: boolean; canEdit: boolean; version: string | null; linkedTo: unknown }>;
    expect(list.map((s) => s.section)).toEqual([...SETTINGS_SECTION_KEYS]);
    expect(list.filter((s) => s.kind === 'stored').map((s) => s.section).sort()).toEqual([...STORED].sort());
    expect(list.filter((s) => s.kind === 'linked').map((s) => s.section).sort()).toEqual([...LINKED].sort());
    expect(list.filter((s) => s.kind === 'deferred').map((s) => s.section).sort()).toEqual([...DEFERRED].sort());
    expect(list.filter((s) => s.kind === 'view').map((s) => s.section)).toEqual(['security']);
    expect(list.every((s) => s.canView)).toBe(true);
    expect(list.filter((s) => s.canEdit).map((s) => s.section).sort()).toEqual([...STORED].sort());
    expect(list.find((s) => s.section === 'approval-limits')).toMatchObject({ starred: true, linkedTo: { module: 'Finance', endpoint: '/settings/finance' } });
    expect(list.find((s) => s.section === 'security')).toMatchObject({ starred: true, linkedTo: null });
    expect(list.find((s) => s.section === 'company')).toMatchObject({ starred: false, linkedTo: null, version: null });
    // nothing is saved yet: reading never creates a row
    expect(await prisma.systemSetting.count()).toBe(0);
  });

  it('the Owner sees all 18 and can change none of them', async () => {
    const list = (await read(OWNER, '/settings').expect(200)).body as Array<{ section: string; canEdit: boolean }>;
    expect(list.map((s) => s.section)).toEqual([...SETTINGS_SECTION_KEYS]);
    expect(list.some((s) => s.canEdit)).toBe(false);
    for (const key of SETTINGS_SECTION_KEYS) await read(OWNER, `/settings/${key}`).expect(200);
    expect((await read(OWNER, '/settings/company').expect(200)).body.canEdit).toBe(false);
  });

  it('the CTO sees the company, work, security, alert, retention and backup sections but no finance or sales section', async () => {
    const list = (await read(CTO, '/settings').expect(200)).body as Array<{ section: string; canEdit: boolean }>;
    expect(list.map((s) => s.section)).toEqual(SETTINGS_SECTION_KEYS.filter((k) => CTO_SEES.includes(k)));
    expect(list.some((s) => s.canEdit)).toBe(false);
    for (const key of ['company', 'alert-rules', 'retention', 'security']) expect((await read(CTO, `/settings/${key}`).expect(200)).body.canEdit).toBe(false);
    for (const key of HIDDEN_FROM_CTO) {
      // `GET /settings/tax-slabs` is the payroll module's own static route (it lets anyone with settings.view read the slab table), so
      // the section name never reaches the generic handler there; its history and its PATCH do
      if (!OWNED_ELSEWHERE.includes(key)) {
        const res = await read(CTO, `/settings/${key}`).expect(404);
        expect(res.body).toMatchObject({ statusCode: 404, code: 'not_found' });
      }
      await read(CTO, `/settings/${key}/history`).expect(404);
    }
    // the list equals what the pure rule says for the CTO's real permissions (a role change cannot silently widen it)
    const ctoId = (await prisma.employee.findUniqueOrThrow({ where: { empId: CTO } })).id;
    const perms = (await t.app.get(PermissionService).getEffectiveAccess(ctoId)).permissions;
    expect(SETTINGS_SECTIONS.filter((s) => sectionVisibleTo(perms, s)).map((s) => s.key)).toEqual(list.map((s) => s.section));
    expect(perms.has('audit.view')).toBe(false); // the CTO reads the history of a section without the audit log
  });

  it('Finance, Sales and a developer: an empty list, and 404 on every section, history and unknown name', async () => {
    for (const who of [FINANCE, SALES, DEV]) {
      expect((await read(who, '/settings').expect(200)).body).toEqual([]);
      for (const key of ['company', 'alert-rules', 'security', 'approval-limits', 'finance-year', 'sales', 'no-such-section']) {
        await read(who, `/settings/${key}`).expect(404);
      }
      await read(who, '/settings/company/history').expect(404);
    }
    // the existing finance test (m9-close): Finance gets 404, not 403, for the old approval-limits name
    await read(FINANCE, '/settings/approval-limits').expect(404);
  });

  it('a refused look at a real section is audited and recorded as a blocked attempt; a name that exists nowhere is not', async () => {
    const denied = () => prisma.auditLog.count({ where: { action: 'access.denied', targetType: 'settings', outcome: 'denied' } });
    const before = await denied();
    await read(FINANCE, '/settings/approval-limits').expect(404);
    expect(await denied()).toBe(before + 1);
    const row = await prisma.auditLog.findFirstOrThrow({ where: { action: 'access.denied', targetType: 'settings' }, orderBy: { occurredAt: 'desc' } });
    expect(row).toMatchObject({ targetId: 'approval-limits', reason: 'no_settings_view' });
    await read(CTO, '/settings/currencies').expect(404);
    expect((await prisma.auditLog.findFirstOrThrow({ where: { action: 'access.denied', targetType: 'settings' }, orderBy: { occurredAt: 'desc' } })).reason).toBe('section_gated');
    const afterReal = await denied();
    await read(DIRECTOR, '/settings/no-such-section').expect(404);
    expect(await denied()).toBe(afterReal);
    await settle();
    const blocked = await prisma.activityEvent.count({ where: { action: 'blocked', employee: { empId: FINANCE } } });
    expect(blocked).toBeGreaterThanOrEqual(1);
  });
});

describe('what each kind of section answers', () => {
  it('a stored section with nothing saved: the defaults, version null, no author', async () => {
    const company = (await read(DIRECTOR, '/settings/company').expect(200)).body;
    expect(company).toEqual({ starred: false, section: 'company', kind: 'stored', values: COMPANY_DEFAULTS, version: null, isDefault: true, updatedAt: null, updatedBy: null, canEdit: true });
    expect((await read(DIRECTOR, '/settings/alert-rules').expect(200)).body).toMatchObject({ values: ALERT_RULES_DEFAULTS, version: null, isDefault: true });
    expect((await read(DIRECTOR, '/settings/retention').expect(200)).body).toMatchObject({ values: RETENTION_DEFAULTS, version: null, isDefault: true });
  });

  it('a linked section answers where it is edited, not its data', async () => {
    const res = (await read(DIRECTOR, '/settings/approval-limits').expect(200)).body;
    expect(res).toEqual({ starred: true, section: 'approval-limits', kind: 'linked', linkedTo: { module: 'Finance', endpoint: '/settings/finance', screen: '/settings?section=approval-limits' }, canEdit: false });
    expect((await read(DIRECTOR, '/settings/holidays').expect(200)).body.linkedTo).toMatchObject({ module: 'Attendance', endpoint: '/holidays' });
    expect((await read(DIRECTOR, '/settings/schedule').expect(200)).body.linkedTo).toMatchObject({ module: 'Attendance', endpoint: '/settings/work-schedule' });
    expect((await read(DIRECTOR, '/settings/backups').expect(200)).body.linkedTo).toMatchObject({ module: 'Backups', endpoint: '/backups/status' });
    // three section names are also static routes of the module that owns the data (task-sizes, score-weights, tax-slabs): that module
    // answers GET /settings/<name> with its own data, and the descriptor is in the list (GET /settings) and in the 409 of a PATCH
    expect(Array.isArray((await read(DIRECTOR, '/settings/task-sizes').expect(200)).body)).toBe(true);
    const index = (await read(DIRECTOR, '/settings').expect(200)).body as Array<{ section: string; linkedTo: unknown }>;
    expect(index.find((s) => s.section === 'task-sizes')?.linkedTo).toEqual({ module: 'Tasks', endpoint: '/settings/task-sizes', screen: '/settings?section=task-sizes' });
    expect(index.find((s) => s.section === 'score-weights')?.linkedTo).toMatchObject({ module: 'Performance', endpoint: '/settings/score-weights' });
    expect(index.find((s) => s.section === 'tax-slabs')?.linkedTo).toMatchObject({ module: 'Payroll', endpoint: '/settings/tax-slabs' });
    // the sales sections point to the settings routes of Modules 15 and 16, and those routes answer
    for (const [section, module, endpoint] of [['sales', 'Sales', '/settings/modules/sales'], ['sales-tools', 'Integrations', '/settings/modules/integrations']] as const) {
      const linked = (await read(DIRECTOR, `/settings/${section}`).expect(200)).body;
      expect(linked, section).toMatchObject({ kind: 'linked', canEdit: false, linkedTo: { module, endpoint } });
      expect(linked.values, section).toBeUndefined();
      expect((await read(DIRECTOR, endpoint).expect(200)).body, section).toMatchObject({ module: endpoint.split('/').pop() });
    }
  });

  it('the security rules are the constants the login code really uses, read only', async () => {
    const res = (await read(CTO, '/settings/security').expect(200)).body;
    expect(res).toMatchObject({ section: 'security', kind: 'view', starred: true, canEdit: false });
    expect(res.values).toEqual({
      minLength: MIN_PASSWORD_LENGTH,
      historyCount: PASSWORD_HISTORY_DEPTH,
      lockoutAttempts: MAX_FAILED_PASSWORDS,
      idleMinutes: IDLE_LIMIT_MS / 60_000,
      financeIdleMinutes: FINANCE_IDLE_LIMIT_MS / 60_000,
      maxSessionHours: MAX_SESSION_MS / 3_600_000,
      resetLinkMinutes: RESET_LINK_MINUTES,
      twoFactor: expect.any(String),
    });
    expect(res.values.twoFactor).toMatch(/^Required for the Owner/); // this server runs with codes on (see m2-two-factor-off for off)
    expect(MAX_PASSWORD_LENGTH).toBe(128);
    expect(settingsSecurityViewSchema.safeParse(res.values).success).toBe(true);
    expect([res.values.minLength, res.values.historyCount, res.values.lockoutAttempts, res.values.idleMinutes, res.values.financeIdleMinutes, res.values.maxSessionHours, res.values.resetLinkMinutes]).toEqual([10, 3, 5, 30, 10, 12, 15]);
    // nobody changes it here, not even the Director
    expect((await change(DIRECTOR, 'security', { reason: 'Shorter passwords please', version: null, value: { minLength: 6 } }).expect(409)).body).toMatchObject({ code: 'read_only_section' });
  });
});

describe('the Director changes a stored section: version, audit row, the same record Module 4 reads', () => {
  beforeAll(confirmDirector);

  it('first save: version null becomes a time; the row, the audit row and the answer agree', async () => {
    const res = await change(DIRECTOR, 'alert-rules', { reason: 'Raise the large export limit', version: null, value: { largeExportRows: 1000 } }).expect(200);
    const v1 = res.body.version as string;
    expect(v1).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(res.body).toMatchObject({ section: 'alert-rules', kind: 'stored', isDefault: false, updatedAt: v1, updatedBy: DIRECTOR, canEdit: true, values: { ...ALERT_RULES_DEFAULTS, largeExportRows: 1000 } });

    const row = await storedRow('alert-rules');
    expect(row?.updatedAt.toISOString()).toBe(v1);
    expect(row?.values).toMatchObject({ largeExportRows: 1000, newDevice: true });
    const [audit] = await auditRows('alert-rules');
    expect(audit).toMatchObject({ action: 'settings.alert_rules.changed', targetType: 'settings', targetId: 'alert-rules', reason: 'Raise the large export limit', outcome: 'success' });
    expect(audit.details).toEqual({ before: { largeExportRows: 500 }, after: { largeExportRows: 1000 }, version: v1 });
    const director = await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } });
    expect(audit.actorId).toBe(director.id);

    // everyone who may read it sees the saved values and who changed them
    const seen = (await read(OWNER, '/settings/alert-rules').expect(200)).body;
    expect(seen).toMatchObject({ version: v1, isDefault: false, updatedBy: DIRECTOR, canEdit: false, values: { largeExportRows: 1000 } });
    const item = ((await read(CTO, '/settings').expect(200)).body as Array<{ section: string; version: string | null; updatedBy: string | null }>).find((s) => s.section === 'alert-rules');
    expect(item).toMatchObject({ version: v1, updatedBy: DIRECTOR });
    // Module 4 reads the very same row, with no delay (it reads on every use)
    expect((await t.app.get(ActivityAlertsService).rules()).largeExportRows).toBe(1000);
  });

  it('the next save needs the new version; the audit row has the old and the new value and a newer version', async () => {
    const v1 = (await versionOf('alert-rules')) as string;
    t.clock.advance(5);
    const res = await change(DIRECTOR, 'alert-rules', { reason: 'Two people asked for 800', version: v1, value: { largeExportRows: 800, salaryViewsPerHour: 3 } }).expect(200);
    const v2 = res.body.version as string;
    expect(Date.parse(v2)).toBeGreaterThan(Date.parse(v1));
    const rows = await auditRows('alert-rules');
    expect(rows).toHaveLength(2);
    expect(rows[1].details).toEqual({ before: { largeExportRows: 1000, salaryViewsPerHour: 5 }, after: { largeExportRows: 800, salaryViewsPerHour: 3 }, version: v2 });
    expect(rows[1].reason).toBe('Two people asked for 800');
    expect((await storedRow('alert-rules'))?.values).toMatchObject({ largeExportRows: 800, salaryViewsPerHour: 3, financeAttempts: 3 });
  });

  it('a save that changes nothing is refused and leaves no trace', async () => {
    const v = (await versionOf('alert-rules')) as string;
    const rows = (await auditRows('alert-rules')).length;
    const res = await change(DIRECTOR, 'alert-rules', { reason: 'Setting it to what it is', version: v, value: { largeExportRows: 800 } }).expect(400);
    expect(res.body).toMatchObject({ code: 'nothing_changed' });
    expect(await versionOf('alert-rules')).toBe(v);
    expect(await auditRows('alert-rules')).toHaveLength(rows);
  });

  it('no secret reaches the audit row: a CNIC typed into the address is scrubbed there', async () => {
    const res = await change(DIRECTOR, 'company', { reason: 'Registered office moved', version: null, value: { address: 'Office 4, plot 9, ID 35202-1234567-1, Dadu' } }).expect(200);
    expect(res.body.values.address).toContain('35202-1234567-1'); // the company's own record keeps what was typed
    const [audit] = await auditRows('company');
    expect(JSON.stringify(audit.details)).not.toContain('35202-1234567-1');
    expect(JSON.stringify(audit.details)).toContain('[hidden]');
  });

  it('the audit row and the settings row are one transaction: a failing audit write undoes the change', async () => {
    const v = (await versionOf('retention')) as string | null;
    expect(v).toBeNull();
    const audit = t.app.get(AuditService);
    const spy = vi.spyOn(audit, 'record').mockImplementationOnce(async () => {
      throw new Error('audit store down');
    });
    try {
      await change(DIRECTOR, 'retention', { reason: 'Keep sessions two years', version: null, value: { sessionsYears: 2 } }).expect(500);
    } finally {
      spy.mockRestore();
    }
    expect(await storedRow('retention')).toBeNull();
    expect(await auditRows('retention')).toHaveLength(0);
    // and the same request works again once the audit store is back
    await change(DIRECTOR, 'retention', { reason: 'Keep sessions two years', version: null, value: { sessionsYears: 2 } }).expect(200);
    expect(await auditRows('retention')).toHaveLength(1);
  });
});

describe('two people save at the same time: one wins, one gets version_conflict', () => {
  beforeAll(confirmDirector);

  it('two saves of a saved row with the same version (the row is locked): one 200, one 409', async () => {
    expect(await storedRow('company')).not.toBeNull(); // saved by the scrub test above
    const v = (await versionOf('company')) as string;
    const results = await Promise.all([
      change(DIRECTOR, 'company', { reason: 'Add the trading name', version: v, value: { tradingName: 'Aceva Tech' } }),
      change(DIRECTOR, 'company', { reason: 'Add the legal name', version: v, value: { legalName: 'Aceva Technologies (Pvt) Ltd' } }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = results.find((r) => r.status === 200)!;
    const loser = results.find((r) => r.status === 409)!;
    expect(loser.body).toMatchObject({ statusCode: 409, code: 'version_conflict', version: winner.body.version, values: winner.body.values });
    expect(loser.body.message).toMatch(/Someone else changed/);
    // exactly one audit row for the pair, and the row holds the winner only
    const rows = await auditRows('company');
    expect(rows.filter((r) => r.reason === 'Add the trading name' || r.reason === 'Add the legal name')).toHaveLength(1);
    expect((await storedRow('company'))?.updatedAt.toISOString()).toBe(winner.body.version);
  });

  it('no row at all (nothing to lock): two first saves with version null, one 200 and one 409', async () => {
    // retention was saved above; put it back to "never saved" with SQL (system_settings is an ordinary table)
    await prisma.$executeRaw`DELETE FROM system_settings WHERE section = 'retention'`;
    expect(await storedRow('retention')).toBeNull();
    const before = (await auditRows('retention')).length;
    const results = await Promise.all([
      change(DIRECTOR, 'retention', { reason: 'Keep finance eleven years', version: null, value: { financeYears: 11 } }),
      change(DIRECTOR, 'retention', { reason: 'Keep actions four years', version: null, value: { actionsYears: 4 } }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const loser = results.find((r) => r.status === 409)!;
    const winner = results.find((r) => r.status === 200)!;
    expect(loser.body).toMatchObject({ code: 'version_conflict', version: winner.body.version });
    expect((await auditRows('retention')).length).toBe(before + 1);
    const row = await storedRow('retention');
    expect(row?.updatedAt.toISOString()).toBe(winner.body.version);
    // the loser's change is NOT in the row
    const values = row?.values as Record<string, number>;
    expect(Object.values(values).filter((n) => n === 11 || n === 4)).toHaveLength(1);
  });

  it('five at once with the same version: exactly one wins', async () => {
    const v = (await versionOf('alert-rules')) as string;
    const results = await Promise.all([1, 2, 3, 4, 5].map((n) => change(DIRECTOR, 'alert-rules', { reason: `Race number ${n}`, version: v, value: { financeAttempts: 10 + n } })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    expect(results.every((r) => r.status === 200 || r.status === 409)).toBe(true);
  });

  it('a version that is out of date, or null against a saved row, is a conflict that carries the current version and values', async () => {
    const v = (await versionOf('alert-rules')) as string;
    const stale = Date.parse(v) - 1000;
    const old = await change(DIRECTOR, 'alert-rules', { reason: 'Using an old page', version: new Date(stale).toISOString(), value: { financeAttempts: 4 } }).expect(409);
    expect(old.body).toMatchObject({ code: 'version_conflict', version: v });
    expect(old.body.values).toMatchObject({ largeExportRows: 800 });
    const nul = await change(DIRECTOR, 'alert-rules', { reason: 'Using a very old page', version: null, value: { financeAttempts: 4 } }).expect(409);
    expect(nul.body).toMatchObject({ code: 'version_conflict', version: v });
    expect(await versionOf('alert-rules')).toBe(v);
  });
});

describe('validation: bad values are 400 with the field, and nothing is written', () => {
  const rowsBefore = async () => ({ changes: await changedRows(), alert: await versionOf('alert-rules'), retention: await versionOf('retention'), company: await versionOf('company') });
  let snapshot: Awaited<ReturnType<typeof rowsBefore>>;
  beforeAll(confirmDirector);

  it('the body must be { reason, version, value } and nothing else', async () => {
    snapshot = await rowsBefore();
    const v = (await versionOf('alert-rules')) as string;
    const bad: unknown[] = [
      null,
      [],
      'text',
      {},
      { version: v, value: { financeAttempts: 5 } }, // no reason
      { reason: 'Missing the version', value: { financeAttempts: 5 } },
      { reason: 'Missing the value', version: v },
      { reason: 'Old name for value', version: v, values: { financeAttempts: 5 } },
      { reason: 'An extra field', version: v, value: { financeAttempts: 5 }, force: true },
      { reason: 'abcd', version: v, value: { financeAttempts: 5 } }, // reason too short
      { reason: 'x'.repeat(501), version: v, value: { financeAttempts: 5 } },
      { reason: '   ', version: v, value: { financeAttempts: 5 } },
      { reason: 'Two lines\nof reason', version: v, value: { financeAttempts: 5 } },
      { reason: 'A tab\there', version: v, value: { financeAttempts: 5 } },
      { reason: 'Direction ‮flip', version: v, value: { financeAttempts: 5 } },
      { reason: 12345, version: v, value: { financeAttempts: 5 } },
      { reason: 'Version as a number', version: 5, value: { financeAttempts: 5 } },
      { reason: 'Version as epoch', version: Date.parse(v), value: { financeAttempts: 5 } },
      { reason: 'Version without millis', version: v.replace('.', 'x'), value: { financeAttempts: 5 } },
      { reason: 'Version text', version: 'latest', value: { financeAttempts: 5 } },
      { reason: 'Version object', version: { $gt: '' }, value: { financeAttempts: 5 } },
      { reason: 'Empty value', version: v, value: {} },
      { reason: 'Value is a list', version: v, value: [1, 2] },
      { reason: 'Value is text', version: v, value: 'financeAttempts=5' },
      { reason: 'Value is null', version: v, value: null },
    ];
    for (const body of bad) {
      const res = await change(DIRECTOR, 'alert-rules', body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(await rowsBefore()).toEqual(snapshot);
  });

  it('a field that the section does not have is refused by name, including prototype tricks', async () => {
    const v = (await versionOf('alert-rules')) as string;
    const raw = (version: string, value: string) => t.as(DIRECTOR).patch(`${API}/settings/alert-rules`).set('Content-Type', 'application/json').send(`{"reason":"Trying a field","version":"${version}","value":${value}}`);
    for (const key of ['nope', 'password', 'syncFailing', 'constructor', 'prototype', 'toString', 'hasOwnProperty']) {
      const res = await raw(v, `{"${key}":1}`);
      expect(res.status, key).toBe(400);
      expect(res.body.code, key).toBe('validation_failed');
      expect(res.body.issues[0], key).toMatchObject({ path: key, code: 'unknown_key' });
    }
    // `__proto__` from JSON is an own key: it may be dropped or refused, but it is never a way to set a value or to reach the prototype
    const alone = await raw(v, '{"__proto__":{"largeExportRows":1}}');
    expect(alone.status).toBe(400);
    const beside = await raw(v, '{"__proto__":{"largeExportRows":1},"financeAttempts":9}');
    expect(beside.status).toBe(400);
    expect(beside.body.issues.map((i: { path: string }) => i.path)).toContain('value.__proto__');
    expect((await storedRow('alert-rules'))?.values).toMatchObject({ largeExportRows: 800 });
    expect(({} as Record<string, unknown>).nope).toBeUndefined();
    expect(({} as Record<string, unknown>).largeExportRows).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'password')).toBe(false);
  });

  it('alert rules: bounds, types and the clock format', async () => {
    const v = (await versionOf('alert-rules')) as string;
    const bad: Array<Record<string, unknown>> = [
      { largeExportRows: 0 },
      { largeExportRows: -5 },
      { largeExportRows: 1_000_001 },
      { largeExportRows: 12.5 },
      { largeExportRows: '500' },
      { largeExportRows: null },
      { largeExportRows: Number.MAX_SAFE_INTEGER },
      { salaryViewsPerHour: 0 },
      { salaryViewsPerHour: 1001 },
      { financeAttempts: 0 },
      { financeAttempts: 1001 },
      { outsideFrom: '25:00' },
      { outsideFrom: '20:60' },
      { outsideFrom: '8pm' },
      { outsideTo: '7:00' },
      { outsideTo: '07:00:00' },
      { newDevice: 'yes' },
      { newCity: 1 },
      { outsideHours: null },
      // the thresholds of the sales tool alerts are Module 16's own settings: refused here even with a sensible value
      { syncFailingMinutes: 60 },
      { creditsBelow: 1000 },
      { bounceRatePct: 3 },
      { financeAttempts: { $gt: 1 } },
    ];
    for (const value of bad) {
      const res = await change(DIRECTOR, 'alert-rules', { reason: 'A value that is not allowed', version: v, value });
      expect(res.status, JSON.stringify(value)).toBe(400);
      expect(res.body.code, JSON.stringify(value)).toBe('validation_failed');
      expect(res.body.issues.length).toBeGreaterThan(0);
    }
    // every bound is also reachable from the inside
    const ok = await change(DIRECTOR, 'alert-rules', { reason: 'The widest values allowed', version: v, value: { largeExportRows: 1_000_000, salaryViewsPerHour: 1000, financeAttempts: 1000, outsideFrom: '00:00', outsideTo: '23:59' } }).expect(200);
    expect(ok.body.values).toMatchObject({ largeExportRows: 1_000_000, outsideTo: '23:59', financeAttempts: 1000 });
    for (const retired of ['syncFailingMinutes', 'creditsBelow', 'bounceRatePct']) expect(ok.body.values, retired).not.toHaveProperty(retired);
    // put the working values back
    await change(DIRECTOR, 'alert-rules', { reason: 'Back to the normal values', version: ok.body.version, value: { largeExportRows: 800, salaryViewsPerHour: 3, financeAttempts: 3, outsideFrom: '20:00', outsideTo: '07:00' } }).expect(200);
  });

  it('retention: below the plan floor is below_policy_floor with the field and the floor; the floor itself and longer are fine', async () => {
    const floors: Array<[string, number, number]> = [
      ['sessionsYears', 0, 1],
      ['sessionsYears', -1, 1],
      ['actionsYears', 2, 3],
      ['actionsYears', 0, 3],
      ['financeYears', 9, 10],
      ['financeYears', 1, 10],
    ];
    for (const [field, value, floor] of floors) {
      const v = await versionOf('retention');
      const res = await change(DIRECTOR, 'retention', { reason: 'Shorter than the plan allows', version: v, value: { [field]: value } }).expect(400);
      expect(res.body, `${field}=${value}`).toMatchObject({ statusCode: 400, code: 'below_policy_floor', field, floor });
    }
    // two floors broken at once: one answer, both listed
    const both = await change(DIRECTOR, 'retention', { reason: 'Shorter than the plan allows', version: await versionOf('retention'), value: { sessionsYears: 0, financeYears: 5 } }).expect(400);
    expect(both.body.code).toBe('below_policy_floor');
    expect(both.body.issues.map((i: { path: string }) => i.path).sort()).toEqual(['financeYears', 'sessionsYears']);
    // not a floor problem: wrong kind of number
    for (const value of [3.5, '3', 101, null]) {
      const res = await change(DIRECTOR, 'retention', { reason: 'Not a whole number of years', version: await versionOf('retention'), value: { actionsYears: value } }).expect(400);
      expect(res.body.code).toBe('validation_failed');
    }
    // at the floor and above it is accepted
    const atFloor = await change(DIRECTOR, 'retention', { reason: 'Exactly the plan minimum', version: await versionOf('retention'), value: { sessionsYears: 1, actionsYears: 3, financeYears: 10 } });
    expect([200, 400]).toContain(atFloor.status); // 400 only when nothing differs from the saved values
    const longer = await change(DIRECTOR, 'retention', { reason: 'Keep finance records twelve years', version: await versionOf('retention'), value: { financeYears: 12 } }).expect(200);
    expect(longer.body.values).toMatchObject({ financeYears: 12 });
    expect(Object.keys(longer.body.values).sort()).toEqual(['actionsYears', 'financeYears', 'sessionsYears']);
  });

  it('company: lengths, characters and markup', async () => {
    const bad: Array<Record<string, unknown>> = [
      { legalName: '' },
      { legalName: 'A' },
      { legalName: 'x'.repeat(121) },
      { legalName: '<script>alert(1)</script>' },
      { legalName: 'Aceva\nLimited' },
      { tradingName: 'x'.repeat(121) },
      { tradingName: '<b>Aceva</b>' },
      { ntn: 'abc' },
      { ntn: '1'.repeat(21) },
      { secpNumber: 'x'.repeat(31) },
      { secpNumber: '<1>' },
      { address: 'x'.repeat(301) },
      { address: 'Line one\nline two' },
      { address: 'a > b' },
      { phone: 'call me' },
      { phone: '1'.repeat(31) },
      { website: 'javascript:alert(1)' },
      { website: 'ftp://acevatech.com' },
      { website: 'acevatech' },
      { emailDomain: 'user@acevatech.com' },
      { emailDomain: 'x'.repeat(101) },
      { outreachPostalAddress: 'x'.repeat(301) },
      { legalName: 12 },
      { legalName: ['Aceva'] },
      { legalName: { a: 1 } },
    ];
    for (const value of bad) {
      const v = await versionOf('company');
      const res = await change(DIRECTOR, 'company', { reason: 'A value that is not allowed', version: v, value });
      expect(res.status, JSON.stringify(value)).toBe(400);
    }
    // a big body is refused whole
    const big = await change(DIRECTOR, 'company', { reason: 'Far too much text', version: await versionOf('company'), value: { address: 'x'.repeat(9000) } });
    expect(big.status).toBe(400);
    // good values, including another script
    const good = await change(DIRECTOR, 'company', {
      reason: 'Registration details received',
      version: await versionOf('company'),
      value: { ntn: '8834521-6', secpNumber: 'CUIN 0123456', phone: '(025) 4711-200', website: 'https://acevatech.com/about', emailDomain: 'acevatech.com', tradingName: 'ایسیوا Aceva' },
    }).expect(200);
    expect(good.body.values).toMatchObject({ ntn: '8834521-6', phone: '(025) 4711-200', tradingName: 'ایسیوا Aceva' });
  });

  it('after all those refusals no value and no version moved, and no audit row was added by a refusal', async () => {
    const now = await rowsBefore();
    // only the successful saves of this block changed anything: every refusal left the counts as they were at the start of the block
    expect(now.changes).toBeGreaterThan(snapshot.changes);
    const rows = await prisma.auditLog.findMany({ where: { action: { startsWith: 'settings.', endsWith: '.changed' } } });
    for (const row of rows) expect(row.reason).not.toMatch(/not allowed|plan allows|Not a whole number|Far too much|Trying a field|Missing|Old name|An extra field/);
  });
});

describe('who may change what', () => {
  const body = () => ({ reason: 'Trying to change a setting', version: null, value: { financeAttempts: 4 } });

  it('the Owner and the CTO: 403 with the view-only message, in the audit log as a refused attempt', async () => {
    const before = await changedRows();
    const denied = () => prisma.auditLog.count({ where: { action: 'access.denied', targetType: 'settings', reason: 'view_only' } });
    const d0 = await denied();
    for (const who of [OWNER, CTO]) {
      for (const section of ['company', 'alert-rules', 'retention']) {
        const res = await change(who, section, { ...body(), version: await versionOf(section) }).expect(403);
        expect(res.body).toEqual({ statusCode: 403, code: 'view_only', message: VIEW_ONLY });
      }
    }
    expect(await denied()).toBe(d0 + 6);
    expect(await changedRows()).toBe(before);
    // the Owner sees linked finance sections, so the answer there is also view only; the CTO does not see them: 404
    expect((await change(OWNER, 'approval-limits', body()).expect(403)).body.message).toBe(VIEW_ONLY);
    await change(CTO, 'approval-limits', body()).expect(404);
    await change(CTO, 'currencies', body()).expect(404);
    await change(CTO, 'sales', body()).expect(404);
  });

  it('Finance, Sales and a developer: 404, as if the section did not exist', async () => {
    for (const who of [FINANCE, SALES, DEV]) {
      for (const section of ['company', 'alert-rules', 'retention', 'approval-limits', 'security', 'nothing-here']) {
        await change(who, section, body()).expect(404);
      }
    }
  });

  it('a section that lives in another module: the Director gets 409 edit_in_module and where to go', async () => {
    const before = await changedRows();
    for (const section of LINKED) {
      const res = await change(DIRECTOR, section, { reason: 'Changing it in the wrong place', version: null, value: { x: 1 } }).expect(409);
      expect(res.body, section).toMatchObject({ statusCode: 409, code: 'edit_in_module', linkedTo: { module: expect.any(String), endpoint: expect.stringMatching(/^\//), screen: expect.any(String) } });
    }
    for (const section of DEFERRED) {
      const res = await change(DIRECTOR, section, { reason: 'Changing it in the wrong place', version: null, value: { x: 1 } }).expect(409);
      expect(res.body, section).toMatchObject({ code: 'edit_in_module', linkedTo: { module: expect.any(String), endpoint: null } });
    }
    expect((await change(DIRECTOR, 'approval-limits', body()).expect(409)).body.linkedTo).toEqual({ module: 'Finance', endpoint: '/settings/finance', screen: '/settings?section=approval-limits' });
    expect((await change(DIRECTOR, 'tax-slabs', body()).expect(409)).body.linkedTo).toMatchObject({ module: 'Payroll', endpoint: '/settings/tax-slabs' });
    expect((await change(DIRECTOR, 'task-sizes', body()).expect(409)).body.linkedTo).toMatchObject({ module: 'Tasks' });
    expect(await changedRows()).toBe(before);
  });

  it('an unknown section is 404 for the Director too', async () => {
    await change(DIRECTOR, 'no-such-section', body()).expect(404);
    await change(DIRECTOR, 'finance', body()).expect(404); // the old finance settings name is not a section: PUT /settings/finance is the owner's route
  });

  it('only the PATCH verb changes a section here: PUT, POST and DELETE on a section are not routes of this module', async () => {
    const put = await t.as(DIRECTOR).put(`${API}/settings/company`).send({ reason: 'Using the wrong verb', version: null, value: { tradingName: 'X' } });
    const post = await t.as(DIRECTOR).post(`${API}/settings/company`).send({ reason: 'Using the wrong verb', version: null, value: { tradingName: 'X' } });
    const del = await t.as(DIRECTOR).delete(`${API}/settings/company`);
    for (const res of [put, post, del]) expect(res.status).toBe(404);
    expect((await storedRow('company'))?.values).not.toMatchObject({ tradingName: 'X' });
  });
});

describe('history of a section', () => {
  it('the Director, the Owner and the CTO read the same recent changes, newest first, with who, why and the old and new values', async () => {
    const asDirector = (await read(DIRECTOR, '/settings/alert-rules/history?limit=50').expect(200)).body;
    expect(asDirector.section).toBe('alert-rules');
    expect(asDirector.items.length).toBeGreaterThanOrEqual(5);
    const times = asDirector.items.map((i: { at: string }) => Date.parse(i.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(asDirector.items[0]).toMatchObject({ empId: DIRECTOR, reason: expect.any(String), version: expect.stringMatching(/^\d{4}-/), changes: expect.any(Array) });
    const oldest = asDirector.items[asDirector.items.length - 1];
    expect(oldest).toMatchObject({ reason: 'Raise the large export limit', changes: [{ field: 'Large export rows', from: '500', to: '1000' }] });
    expect(asDirector.items[asDirector.items.length - 2]).toMatchObject({ reason: 'Two people asked for 800', changes: [{ field: 'Large export rows', from: '1000', to: '800' }, { field: 'Salary views per hour', from: '5', to: '3' }] });
    expect((await read(OWNER, '/settings/alert-rules/history?limit=50').expect(200)).body).toEqual(asDirector);
    // the CTO holds no audit.view and still sees the history of a section it may open
    expect((await read(CTO, '/settings/alert-rules/history?limit=50').expect(200)).body).toEqual(asDirector);
  });

  it('the history of each stored section holds only that section', async () => {
    const company = (await read(DIRECTOR, '/settings/company/history').expect(200)).body.items;
    expect(company.length).toBeGreaterThanOrEqual(2);
    expect(company.every((i: { changes: Array<{ field: string }> }) => i.changes.length > 0)).toBe(true);
    const alert = (await read(DIRECTOR, '/settings/alert-rules/history?limit=50').expect(200)).body.items;
    expect(alert.some((i: { reason: string }) => i.reason === 'Registration details received')).toBe(false);
  });

  it('limit: default 5, 1 to 50, anything else 400', async () => {
    expect((await read(DIRECTOR, '/settings/alert-rules/history?limit=1').expect(200)).body.items).toHaveLength(1);
    expect((await read(DIRECTOR, '/settings/alert-rules/history').expect(200)).body.items.length).toBeLessThanOrEqual(5);
    for (const bad of ['0', '51', '-1', 'abc', '1.5', '']) {
      const status = (await read(DIRECTOR, `/settings/alert-rules/history?limit=${bad}`)).status;
      expect([400, 200], `limit=${bad}`).toContain(status);
      if (bad !== '') expect(status, `limit=${bad}`).toBe(400);
    }
  });

  it('a section without a history (security, sales) answers an empty list; a hidden one is 404', async () => {
    for (const key of ['security', 'sales', 'sales-tools']) expect((await read(DIRECTOR, `/settings/${key}/history`).expect(200)).body).toEqual({ section: key, items: [] });
    await read(FINANCE, '/settings/alert-rules/history').expect(404);
    await read(DEV, '/settings/security/history').expect(404);
  });

  it('a secret written into an audit row by a careless writer never comes back through the history', async () => {
    const director = await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } });
    await prisma.auditLog.create({
      data: {
        actorId: director.id,
        action: 'settings.retention.changed',
        targetType: 'settings',
        targetId: 'retention',
        reason: 'Token Bearer abcdefgh12345678 and CNIC 35202-1234567-1 pasted by mistake',
        details: { before: { apiKey: 'sk-live-123', sessionsYears: 1 }, after: { apiKey: 'sk-live-456', sessionsYears: 2, password: 'hunter2' }, version: 'not a version' },
      },
    });
    for (const who of [DIRECTOR, OWNER, CTO]) {
      const text = JSON.stringify((await read(who, '/settings/retention/history?limit=50').expect(200)).body);
      for (const secret of ['sk-live', 'hunter2', 'abcdefgh12345678', '35202-1234567-1', 'apiKey', 'password']) expect(text, `${who} ${secret}`).not.toContain(secret);
      expect(text).toContain('Sessions years');
    }
    // a version that is not a time is not passed on as one
    const item = (await read(DIRECTOR, '/settings/retention/history').expect(200)).body.items.find((i: { reason: string }) => i.reason.startsWith('Token'));
    expect(item.version).toBeNull();
  });

  it('a linked section shows the changes its own module wrote (finance settings), with finance figures only for people who may see them', async () => {
    const director = await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } });
    await prisma.auditLog.create({
      data: { actorId: director.id, action: 'finance.settings.changed', targetType: 'settings', targetId: 'finance', reason: 'Management decision', details: { before: { stepUpAbove: '50000.00', financeYearStartMonth: 7 }, after: { stepUpAbove: '70000.00', financeYearStartMonth: 7 } } },
    });
    for (const key of ['approval-limits', 'finance-year']) {
      const items = (await read(DIRECTOR, `/settings/${key}/history`).expect(200)).body.items;
      expect(items[0]).toMatchObject({ reason: 'Management decision', empId: DIRECTOR });
    }
    await read(CTO, '/settings/approval-limits/history').expect(404);
  });

  it("the leave types history shows the types' changes, never one person's allowance or the reason HR typed for it", async () => {
    const director = await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR } });
    await prisma.auditLog.createMany({
      data: [
        { actorId: director.id, action: 'settings.leave_type.created', targetType: 'leave_type', targetId: 'study', reason: 'A study leave type was agreed', details: { name: 'Study leave', yearlyDays: 5, paid: true } },
        { actorId: director.id, action: 'settings.leave_entitlement.set', targetType: 'employee', targetId: DEV, reason: '10 extra days after surgery', details: { leaveType: 'sick', year: 2027, from: 8, to: 18 } },
      ],
    });
    for (const who of [CTO, OWNER, DIRECTOR]) {
      const items = (await read(who, '/settings/leave-types/history?limit=50').expect(200)).body.items;
      expect(items.map((i: { reason: string }) => i.reason), who).toContain('A study leave type was agreed');
      expect(JSON.stringify(items), who).not.toMatch(/surgery|extra days/);
    }
  });
});

describe('starred sections ask for "confirm again" (the generic path, shown with a synthetic starred entry)', () => {
  it('a starred stored section: 403 step_up_required until the Director confirms; the Owner is still just view only', async () => {
    const retention = getSection('retention')!;
    const was = retention.starred;
    retention.starred = true; // synthetic: retention has no star of its own (the alert rules do, tested below)
    try {
      expect((await read(DIRECTOR, '/settings/retention').expect(200)).body.starred).toBe(true);
      expect(((await read(DIRECTOR, '/settings').expect(200)).body as Array<{ section: string; starred: boolean }>).find((s) => s.section === 'retention')?.starred).toBe(true);

      const attempt = async () => change(DIRECTOR, 'retention', { reason: 'Keep sessions three years', version: await versionOf('retention'), value: { sessionsYears: 3 } });
      t.clock.advance(6 * 60_000); // the last confirmation of this session, if any, is stale
      const before = await auditRows('retention');
      const refused = await attempt();
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ code: 'step_up_required' });
      expect(await auditRows('retention')).toHaveLength(before.length);
      expect((await storedRow('retention'))?.values).not.toMatchObject({ sessionsYears: 3 });
      const denial = await prisma.auditLog.findFirstOrThrow({ where: { action: 'access.denied', targetType: 'settings', reason: 'step_up_required' }, orderBy: { occurredAt: 'desc' } });
      expect(denial).toMatchObject({ targetId: 'retention', details: { attempted: 'settings.retention.change' } });

      // the Owner and the CTO never get to the confirmation: they only view, even when the Owner has just confirmed
      expect((await change(OWNER, 'retention', { reason: 'Keep sessions three years', version: await versionOf('retention'), value: { sessionsYears: 3 } }).expect(403)).body.code).toBe('view_only');
      await t.stepUp(OWNER);
      expect((await change(OWNER, 'retention', { reason: 'Keep sessions three years', version: await versionOf('retention'), value: { sessionsYears: 3 } }).expect(403)).body.code).toBe('view_only');
      expect((await change(CTO, 'retention', { reason: 'Keep sessions three years', version: await versionOf('retention'), value: { sessionsYears: 3 } }).expect(403)).body.code).toBe('view_only');

      // after the Director confirms the same request goes through
      await t.stepUp(DIRECTOR);
      const done = await attempt();
      expect(done.status).toBe(200);
      expect(done.body.values.sessionsYears).toBe(3);
      expect(await auditRows('retention')).toHaveLength(before.length + 1);

      // the order is: who may (404, 403, 409), the body (400), confirm again (403), then the version and the values (409, 400): a body that is plainly wrong is a 400 even when the confirmation is stale
      t.clock.advance(6 * 60_000);
      const badBody = await change(DIRECTOR, 'retention', { reason: 'x', version: null, value: { sessionsYears: 3 } });
      expect(badBody.status).toBe(400);
      // and a linked section never asks for it: the answer is 409 edit_in_module before anything else
      expect((await change(DIRECTOR, 'approval-limits', { reason: 'Changing it in the wrong place', version: null, value: { x: 1 } }).expect(409)).body.code).toBe('edit_in_module');
    } finally {
      retention.starred = was;
    }
    expect(getSection('retention')?.starred).toBe(false);
  });

  it('an unstarred section needs no confirmation at all (the last confirmation is stale by now)', async () => {
    t.clock.advance(6 * 60_000);
    const res = await change(DIRECTOR, 'company', { reason: 'No confirmation needed here', version: await versionOf('company'), value: { tradingName: 'Aceva Labs' } });
    expect(res.status).toBe(200);
  });
});

describe('the alert rules ask for "confirm again", and the Owner and the CTO are told who changed what (security review M1)', () => {
  const off = { newDevice: false, newCity: false, largeExportRows: 900000 };
  const REASON = 'Quiet-the-alerts-marker for this check';
  let before = 0;

  it('with a session that has not just confirmed: 403 step_up_required, nothing written, nobody told; the attempt is audited', async () => {
    await confirmDirector();
    await change(DIRECTOR, 'alert-rules', { reason: 'A known starting point', version: await versionOf('alert-rules'), value: { newDevice: true, newCity: true, largeExportRows: 600 } });
    t.clock.advance(6 * 60_000);
    const row = await storedRow('alert-rules');
    const audits = (await auditRows('alert-rules')).length;
    before = (await rulesNotices()).length;
    const refused = await change(DIRECTOR, 'alert-rules', { reason: REASON, version: await versionOf('alert-rules'), value: off });
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: 'step_up_required' });
    expect(await storedRow('alert-rules')).toEqual(row);
    expect(await auditRows('alert-rules')).toHaveLength(audits);
    expect(await rulesNotices()).toHaveLength(before);
    const denial = await prisma.auditLog.findFirstOrThrow({ where: { action: 'access.denied', targetType: 'settings', reason: 'step_up_required' }, orderBy: { occurredAt: 'desc' } });
    expect(denial).toMatchObject({ targetId: 'alert-rules', details: { attempted: 'settings.alert_rules.change' } });
    // the Owner and the CTO never reach the confirmation: they only view
    for (const who of [OWNER, CTO]) expect((await change(who, 'alert-rules', { reason: REASON, version: null, value: off }).expect(403)).body.code).toBe('view_only');
  });

  it('after confirming: saved, and exactly the Owner and the CTO each get one security alert that names who changed which rule', async () => {
    await t.app.get(NotificationDeliveryService).drain(); // the mails of the changes made above go out first
    await confirmDirector();
    const saved = await change(DIRECTOR, 'alert-rules', { reason: REASON, version: await versionOf('alert-rules'), value: off }).expect(200);
    const made = (await rulesNotices()).slice(before);
    expect(made.map((n) => n.recipient.empId).sort()).toEqual([OWNER, CTO]);
    const director = await prisma.employee.findUniqueOrThrow({ where: { empId: DIRECTOR }, select: { fullName: true } });
    for (const n of made) {
      expect(n).toMatchObject({ type: 'security_alert', essential: true, link: '/settings?section=alert-rules', readAt: null });
      expect(n.body).toBe(`Changed by ${director.fullName} (${DIRECTOR}). New device sign-in alert: on to off; New city sign-in alert: on to off; Large export rows: 600 to 900000.`);
      expect(n.body).not.toContain('Quiet-the-alerts-marker'); // the typed reason stays in the audit log
      expect(n.dedupeKey).toBe(`settings.alert_rules.changed:${saved.body.version}:${n.recipient.empId}`);
      expect(n.deliveries.map((d) => [d.channel, d.status])).toEqual([['email', 'pending']]);
    }
    t.mailer.clear();
    await t.app.get(NotificationDeliveryService).drain();
    const mails = t.mailer.sent.filter((m) => m.subject === `[Aceva] ${RULES_NOTICE}`);
    const addresses = (await prisma.employee.findMany({ where: { empId: { in: [OWNER, CTO] } }, select: { officialEmail: true } })).map((e) => e.officialEmail);
    expect(mails.map((m) => m.to).sort()).toEqual([...addresses].sort());
  });

  it('a save that is refused tells nobody, and neither does a change of another section', async () => {
    await confirmDirector();
    const count = (await rulesNotices()).length;
    await change(DIRECTOR, 'alert-rules', { reason: 'Nothing differs here', version: await versionOf('alert-rules'), value: off }).expect(400);
    await change(DIRECTOR, 'alert-rules', { reason: 'An old version again', version: null, value: { financeAttempts: 9 } }).expect(409);
    await change(DIRECTOR, 'company', { reason: 'Another section entirely', version: await versionOf('company'), value: { tradingName: 'Aceva Works' } }).expect(200);
    expect(await rulesNotices()).toHaveLength(count);
  });

  it('the notice and the change are one transaction: when the two cannot be told, the rules are not changed', async () => {
    await confirmDirector();
    const row = await storedRow('alert-rules');
    const audits = (await auditRows('alert-rules')).length;
    const count = (await rulesNotices()).length;
    const spy = vi.spyOn(t.app.get(NotificationService), 'create').mockImplementationOnce(async () => {
      throw new Error('notification store down');
    });
    try {
      await change(DIRECTOR, 'alert-rules', { reason: 'Switch them on again', version: await versionOf('alert-rules'), value: { newDevice: true } }).expect(500);
    } finally {
      spy.mockRestore();
    }
    expect(await storedRow('alert-rules')).toEqual(row);
    expect(await auditRows('alert-rules')).toHaveLength(audits);
    expect(await rulesNotices()).toHaveLength(count);
  });
});

describe('the alert rules are the rows Module 4 reads: a changed threshold changes the large-export alert', () => {
  beforeAll(confirmDirector);

  const alertsOf = (empId: string) => prisma.securityAlert.findMany({ where: { employee: { empId }, kind: 'large_export' } });

  it('a threshold above the export size raises nothing; lowering it through the settings route raises the alert', async () => {
    await change(DIRECTOR, 'alert-rules', { reason: 'Stop the noise from sign-ins', version: await versionOf('alert-rules'), value: { outsideHours: false, largeExportRows: 2000 } }).expect(200);
    expect((await t.app.get(ActivityAlertsService).rules()).largeExportRows).toBe(2000);

    await t.as(CTO).post(`${API}/activity/export`).send({ rows: 800, format: 'xlsx', module: 'People', dataset: 'Staff list' }).expect(200);
    await settle();
    expect(await alertsOf(CTO)).toHaveLength(0);

    await change(DIRECTOR, 'alert-rules', { reason: 'Flag exports of 300 rows or more', version: await versionOf('alert-rules'), value: { largeExportRows: 300 } }).expect(200);
    expect((await t.app.get(ActivityAlertsService).rules()).largeExportRows).toBe(300);
    await t.as(CTO).post(`${API}/activity/export`).send({ rows: 800, format: 'xlsx', module: 'People', dataset: 'Staff list' }).expect(200);
    await settle();
    const alerts = await alertsOf(CTO);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].rule).toBe('Large export of employee data');
  });

  it('raising it again stops new alerts for exports below the new limit', async () => {
    await change(DIRECTOR, 'alert-rules', { reason: 'Back to a higher limit', version: await versionOf('alert-rules'), value: { largeExportRows: 5000 } }).expect(200);
    // 900 rows is above the default of 500 and below the saved 5000: no alert only if the saved value is the one in force
    await t.as(DEV).post(`${API}/activity/export`).send({ rows: 900, format: 'csv', module: 'People', dataset: 'Staff list' });
    await settle();
    expect(await alertsOf(DEV)).toHaveLength(0);
  });

  it('the stored row keeps working for Module 4 when it holds only some fields (the old way, by SQL)', async () => {
    await prisma.$executeRaw`UPDATE system_settings SET "values" = '{"largeExportRows": 7}'::jsonb WHERE section = 'alert-rules'`;
    expect((await t.app.get(ActivityAlertsService).rules()).largeExportRows).toBe(7);
    const seen = (await read(DIRECTOR, '/settings/alert-rules').expect(200)).body;
    expect(seen.values).toEqual({ ...ALERT_RULES_DEFAULTS, largeExportRows: 7 }); // the screen shows the same merge Module 4 uses
  });
});

describe('hostile section names never give a server error', () => {
  const names = [
    '..', '%2e%2e', '%2e%2e%2f%2e%2e%2fetc%2fpasswd', '%00', 'company%00', '__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'valueOf',
    'COMPANY', 'Company', '%20company', 'company%20', 'company%0a', 'company%2fhistory', 'company%2f..%2fretention', '..%2faudit', '%E0%A4%A', '%FF', '%25', '%',
    '*', '(', ')', '{}', '[]', 'null', 'undefined', 'true', '0', '-1', '1e9', 'NaN', 'a'.repeat(5000), '%F0%9F%98%80', '%E2%80%AE',
    encodeURIComponent("'; DROP TABLE system_settings;--"), encodeURIComponent('" OR 1=1 --'), encodeURIComponent('<script>alert(1)</script>'), encodeURIComponent('${7*7}'), encodeURIComponent('{{7*7}}'),
  ];

  it('the Director gets 404 (or 400 for text that cannot be decoded), never 500, on the section, the history and a change', async () => {
    const counts = await prisma.systemSetting.count();
    for (const name of names) {
      const get = await read(DIRECTOR, `/settings/${name}`);
      expect(get.status, `GET ${name.slice(0, 40)}`).toBeLessThan(500);
      expect([400, 404], `GET ${name.slice(0, 40)}`).toContain(get.status);
      const history = await read(DIRECTOR, `/settings/${name}/history`);
      expect([400, 404], `history ${name.slice(0, 40)}`).toContain(history.status);
      const patch = await change(DIRECTOR, name, { reason: 'Trying a strange name', version: null, value: { a: 1 } });
      expect([400, 404], `PATCH ${name.slice(0, 40)}`).toContain(patch.status);
    }
    expect(await prisma.systemSetting.count()).toBe(counts);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('Finance and anonymous callers get 404 or 401 (400 for undecodable text) and never learn anything', async () => {
    for (const name of names) {
      const finance = await read(FINANCE, `/settings/${name}`);
      expect([400, 404], `finance ${name.slice(0, 40)}`).toContain(finance.status);
      const anon = await read(null, `/settings/${name}`);
      // 404 only for the names that the URL rules turn into another path (".." and its encodings), which is not a settings route at all
      expect([400, 401, 404], `anonymous ${name.slice(0, 40)}`).toContain(anon.status);
      if (anon.status === 404) expect(['..', '%2e%2e', '%2e%2e%2f%2e%2e%2fetc%2fpasswd'], `anonymous ${name.slice(0, 40)}`).toContain(name);
    }
  });

  it('a body that is not JSON, is far too deep or is a huge list never gives a 500', async () => {
    await confirmDirector(); // so these bodies reach the rules of the section, not only the "confirm again" check
    const v = (await versionOf('alert-rules')) as string;
    const send = (raw: string, type = 'application/json') => t.as(DIRECTOR).patch(`${API}/settings/alert-rules`).set('Content-Type', type).send(raw);
    for (const raw of ['{', 'not json', '[[[[[[', '{"reason":"Deep nesting","version":"' + v + '","value":' + '{"a":'.repeat(50) + '1' + '}'.repeat(50) + '}', '{"reason":"A long list","version":"' + v + '","value":{"financeAttempts":' + JSON.stringify(Array.from({ length: 5000 }, () => 1)) + '}}']) {
      const res = await send(raw);
      expect(res.status, raw.slice(0, 30)).toBeLessThan(500);
      expect(res.status, raw.slice(0, 30)).toBeGreaterThanOrEqual(400);
    }
    const text = await send('reason=x', 'text/plain');
    expect(text.status).toBeLessThan(500);
  });
});

describe('the registry the routes use matches the contracts', () => {
  it('every section has the same key, kind and star in the contracts list and the registry', async () => {
    const { SETTINGS_SECTIONS: contract } = await import('@aceva/contracts');
    expect(contract.map((s) => s.key).sort()).toEqual([...SETTINGS_SECTION_KEYS].sort());
    for (const s of SETTINGS_SECTIONS) {
      const c = contract.find((x) => x.key === s.key)!;
      expect(c.kind, s.key).toBe(s.kind);
      expect(c.starred, s.key).toBe(s.starred);
      // the same people may view it in both lists (the contract also names sales.all, which the Owner holds)
      expect([...c.viewPermission].sort(), s.key).toEqual([...s.viewPermission].sort());
      if (s.linkedTo) {
        expect(c.linkedTo?.endpoint ?? null, s.key).toBe(s.linkedTo.endpoints[0] ?? null);
        // the screen of the sales section differs between the two lists ('/settings?section=sales' and '/sales/targets'): the routes answer the contracts' one
        if (s.key !== 'sales') expect(c.linkedTo?.screen, s.key).toBe(s.linkedTo.screen);
      }
    }
  });
});
