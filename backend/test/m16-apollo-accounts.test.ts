import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { companyDay, companyDayRange } from '../src/common/pakistan-time';
import { MailConnector } from '../src/integrations/connectors/mail-connector';
import { TOOL_FETCH } from '../src/integrations/connectors/tool-http';
import { IntegrationAlertsService } from '../src/integrations/integration-alerts.service';
import { SyncService } from '../src/integrations/sync.service';
import { SalesMetricsService } from '../src/sales/sales-metrics.service';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { fakeApolloAccount, FakeMailServer, FakeTools } from './helpers/sales-tools';

/**
 * Module 16, Option B: more than one Apollo account (one per sales team), against the real database with saved sample
 * answers in place of Apollo (no real account is called). The plan's tests: names are checked by one rule; each account
 * has its own key, users, links, sync, status and alerts; the same Apollo user id in two accounts is two tool users; one
 * Apollo seat per person across accounts; the same email through two accounts counts once; a contact becomes one lead
 * (first import wins); the sales status card combines the accounts; an added account is removed as a whole with its
 * history kept. Also MillionVerifier's disposable result. The tests run in order.
 */
const API = '/api/v1';
const OWNER = 'ACV-0001';
const CTO = 'ACV-0004';
const HIRA = 'ACV-0009';
const KAMRAN = 'ACV-0012';
const MAILBOX = 'shared@aceva-mail.test';
const SARA = 'apollo-sara';

const tools = new FakeTools();
const sara = fakeApolloAccount('apollo-sara-master-key-5678');
tools.otherApollos.push(sara);
let t: TestApp;
let prisma: PrismaClient;
let today = '';
let dayStart = 0;
let span = 0;
const ids: Record<string, string> = {};
const lead: Record<string, string> = {};

const as = (who: string) => t.as(who);
const at = (fraction: number) => new Date(dayStart + Math.floor(span * fraction));
const metrics = (empId: string) => t.app.get(SalesMetricsService).dailyValues(ids[empId], today);
const overview = async () => (await as(CTO).get(`${API}/integrations`).expect(200)).body;
const syncNow = async (tool: string) => (await as(CTO).post(`${API}/integrations/${tool}/sync-now`).expect(200)).body;
const openAlerts = (kind: string) => prisma.integrationAlert.findMany({ where: { kind, resolvedAt: null }, orderBy: [{ tool: 'asc' }, { subject: 'asc' }] });
const email = (id: string, user: string, to: string, fraction: number) => ({ id, user_id: user, to_email: to, from_email: MAILBOX, completed_at: at(fraction).toISOString(), status: 'completed' });

/** Save a key, test it and turn the connection on (each step as the CTO, with "confirm again"). */
async function connect(tool: string, key: string): Promise<void> {
  await t.stepUp(CTO);
  await as(CTO).post(`${API}/integrations/${tool}/key`).send({ apiKey: key }).expect(200);
  expect((await as(CTO).post(`${API}/integrations/${tool}/test`).expect(200)).body).toMatchObject({ ok: true });
  await as(CTO).patch(`${API}/integrations/${tool}`).send({ status: 'on' }).expect(200);
}

beforeAll(async () => {
  t = await createTestApp({ overrides: [{ provide: TOOL_FETCH, useValue: tools.fetch }, { provide: MailConnector, useValue: new FakeMailServer() }] });
  await t.signInAll();
  prisma = createTestPrisma();
  today = companyDay(t.clock.now()); // the server's day: until 2:00 AM, still the evening's date
  dayStart = companyDayRange(today).start.getTime(); // the company day starts at 2:00 AM
  span = Math.max(60_000, t.clock.now().getTime() - dayStart);
  for (const e of await prisma.employee.findMany({ select: { id: true, empId: true } })) ids[e.empId] = e.id;
  lead.a = (await as(HIRA).post(`${API}/sales/leads`).send({ source: 'linkedin', fullName: 'Ayesha Khan', email: 'ayesha@a-optb.test', company: { name: 'A OptB', website: 'a-optb.test' } }).expect(201)).body.id;
  lead.d = (await as(HIRA).post(`${API}/sales/leads`).send({ source: 'linkedin', fullName: 'Dana Throw', email: 'dana@d-optb.test', company: { name: 'D OptB', website: 'd-optb.test' } }).expect(201)).body.id;
}, 180000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('Option B: adding an Apollo account', () => {
  it('only the CTO or the Director may add one, with "confirm again"; it starts with no key and turned off', async () => {
    const body = { label: 'sara', displayName: 'Team Sara' };
    await as(OWNER).post(`${API}/integrations/apollo-accounts`).send(body).expect(403);
    await as(HIRA).post(`${API}/integrations/apollo-accounts`).send(body).expect(403);
    expect((await as(CTO).post(`${API}/integrations/apollo-accounts`).send(body).expect(403)).body.code).toBe('step_up_required');
    await t.stepUp(CTO);
    for (const bad of [{ label: 'Sara', displayName: 'Team Sara' }, { label: 'sara-', displayName: 'Team Sara' }, { label: 's', displayName: 'Team Sara' }, { label: 'sara' }]) {
      await as(CTO).post(`${API}/integrations/apollo-accounts`).send(bad).expect(400);
    }
    const made = (await as(CTO).post(`${API}/integrations/apollo-accounts`).send(body).expect(201)).body;
    expect(made).toMatchObject({ tool: SARA, label: 'Apollo (Team Sara)', displayName: 'Team Sara', removable: true, status: 'not_connected', keyLast4: null, connectedAt: null });
    expect(await prisma.integrationConnection.findUniqueOrThrow({ where: { tool: SARA } })).toMatchObject({ enabled: false, paused: false, secretEnc: null });
    expect((await as(CTO).post(`${API}/integrations/apollo-accounts`).send(body).expect(409)).body.code).toBe('name_taken');
    expect((await as(CTO).post(`${API}/integrations/apollo-accounts`).send({ label: 'other', displayName: 'team sara' }).expect(409)).body.code).toBe('team_name_taken');
    // the first account is unchanged, and every connection is listed in order
    const o = await overview();
    expect(o.connections.map((c: { tool: string; status: string; removable: boolean }) => [c.tool, c.status, c.removable])).toEqual([
      ['apollo', 'not_connected', false],
      [SARA, 'not_connected', true],
      ['millionverifier', 'not_connected', false],
      ['mailboxes', 'not_connected', false],
      ['hubspot', 'not_connected', false],
    ]);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: 'integrations.account.created' } });
    expect(audit).toMatchObject({ targetId: SARA, actorId: ids[CTO] });
  });

  it('names that break the rule are not found, and the database refuses them too', async () => {
    for (const tool of ['apollo-X', 'apollo--x', 'apollo-', 'apollo-nope']) await as(CTO).get(`${API}/integrations/${tool}`).expect(404);
    for (const bad of ['apollo-X', 'apollo--x', 'apollo-x', 'apollo-x-', `apollo-${'a'.repeat(21)}`, 'salesforce']) {
      await expect(prisma.$executeRaw`INSERT INTO integration_connections (tool) VALUES (${bad})`).rejects.toThrow();
    }
    // only an added account can be removed, and a removed one holds no key
    await expect(prisma.$executeRaw`UPDATE integration_connections SET removed_at = now() WHERE tool = 'apollo'`).rejects.toThrow();
  });
});

describe('Option B: each account has its own key, users and links', () => {
  it('each key is encrypted on its own; the same Apollo user id in two accounts is two tool users', async () => {
    tools.apollo.users = [{ id: 'u-1', name: 'Hira (first account)', email: 'hira@aceva.test' }];
    sara.users = [{ id: 'u-1', name: 'Kamran (Sara account)', email: 'kamran@aceva.test' }];
    await connect('apollo', tools.apollo.key);
    await connect(SARA, sara.key);
    const rows = await prisma.integrationConnection.findMany({ where: { tool: { in: ['apollo', SARA] } }, orderBy: { tool: 'asc' } });
    expect(rows.map((r) => r.keyLast4)).toEqual(['1234', '5678']);
    expect(rows[0].secretEnc).not.toBe(rows[1].secretEnc);
    expect(JSON.stringify(await overview())).not.toContain(sara.key);
    const first = (await as(CTO).get(`${API}/integrations/apollo/users`).expect(200)).body;
    const second = (await as(CTO).get(`${API}/integrations/${SARA}/users`).expect(200)).body;
    expect(first.map((u: { tool: string; name: string }) => [u.tool, u.name])).toEqual([['apollo', 'Hira (first account)']]);
    expect(second.map((u: { tool: string; name: string }) => [u.tool, u.name])).toEqual([[SARA, 'Kamran (Sara account)']]);
    // a new user nobody is linked to is reported per account, naming the team
    const unlinked = await openAlerts('unlinked_user');
    expect(unlinked.map((a) => [a.tool, a.subject])).toEqual([['apollo', 'u-1'], [SARA, 'u-1']]);
    expect(unlinked[1].title).toBe('New Apollo (Team Sara) user not linked: Kamran (Sara account)');
  });

  it('one Apollo seat per person, across every Apollo account', async () => {
    await as(CTO).put(`${API}/integrations/apollo/users/u-1`).send({ empId: HIRA }).expect(200);
    const refused = (await as(CTO).put(`${API}/integrations/${SARA}/users/u-1`).send({ empId: HIRA }).expect(409)).body;
    expect(refused).toMatchObject({ code: 'already_linked' });
    expect(refused.message).toContain('Apollo');
    expect((await as(CTO).put(`${API}/integrations/${SARA}/users/u-1`).send({ empId: KAMRAN }).expect(200)).body).toMatchObject({ tool: SARA, linkedTo: { empId: KAMRAN } });
    expect(await openAlerts('unlinked_user')).toHaveLength(0);
  });
});

describe('Option B: syncing', () => {
  it('the same email seen through both accounts counts once, for the first one that reported it', async () => {
    tools.apollo.delivered = [email('m1', 'u-1', 'ayesha@a-optb.test', 0.5)];
    // The same message id and send in the other account: its own item, kept as a duplicate and never counted.
    sara.delivered = [{ ...email('m1', 'u-1', 'ayesha@a-optb.test', 0.5), completed_at: new Date(at(0.5).getTime() + 60_000).toISOString() }];
    expect(await syncNow('apollo')).toMatchObject({ result: 'ok', items: 1, duplicates: 0 });
    expect(await syncNow(SARA)).toMatchObject({ result: 'ok', items: 1, duplicates: 1 });
    expect(await prisma.integrationItem.count({ where: { kind: 'email_sent' } })).toBe(2);
    expect((await metrics(HIRA)).emailsSent).toBe(1);
    expect((await metrics(KAMRAN)).emailsSent).toBe(0);
  });

  it("a contact owned by a linked user in the second account becomes that person's lead; an email someone already owns is skipped", async () => {
    sara.contacts = [
      { id: 'k-new', owner_id: 'u-1', name: 'Fresh Person', email: 'fresh@new-optb.test', organization_name: 'New OptB', created_at: at(0.6).toISOString() },
      { id: 'k-dup', owner_id: 'u-1', name: 'Ayesha Again', email: 'ayesha@a-optb.test', organization_name: 'A OptB', created_at: at(0.6).toISOString() },
    ];
    await syncNow(SARA);
    expect(await prisma.salesLead.findMany({ where: { emailNormalized: 'fresh@new-optb.test' }, select: { ownerId: true } })).toEqual([{ ownerId: ids[KAMRAN] }]);
    // still one lead with that address, still Hira's: ownership never moves
    expect(await prisma.salesLead.findMany({ where: { emailNormalized: 'ayesha@a-optb.test' }, select: { id: true, ownerId: true } })).toEqual([{ id: lead.a, ownerId: ids[HIRA] }]);
    const entry = await prisma.auditLog.findFirstOrThrow({ where: { action: 'integrations.lead.imported' } });
    expect(entry.details).toMatchObject({ apolloAccount: SARA, onBehalfOf: KAMRAN });
  });

  it('a wrong key in one account fails only that account; the other keeps working, and each is scheduled on its own', async () => {
    const real = sara.key;
    sara.key = 'sara-key-was-revoked-0000';
    for (let i = 0; i < 4; i++) expect(await syncNow(SARA)).toMatchObject({ result: i < 3 ? 'retrying' : 'failed' });
    expect(await syncNow('apollo')).toMatchObject({ result: 'ok' });
    const byTool = Object.fromEntries((await overview()).connections.map((c: { tool: string; status: string }) => [c.tool, c.status]));
    expect(byTool).toMatchObject({ apollo: 'working', [SARA]: 'failing' });
    const failed = await openAlerts('sync_failed');
    expect(failed.map((a) => a.tool)).toEqual([SARA]);
    expect(failed[0].title).toContain('Apollo (Team Sara)');
    // the sales team sees one combined Apollo status: on, and failing because one account is
    expect((await as(HIRA).get(`${API}/sales/tool-status`).expect(200)).body.apollo).toMatchObject({ connected: true, failing: true });

    // both due at once: each runs, and the failing one does not stop the other
    await prisma.integrationConnection.updateMany({ where: { tool: { in: ['apollo', SARA] } }, data: { nextSyncAt: new Date(t.clock.now().getTime() - 1000) } });
    expect(await t.app.get(SyncService).runDue()).toBe(2);
    const latest = async (tool: string) => (await prisma.integrationSyncRun.findFirstOrThrow({ where: { tool }, orderBy: { startedAt: 'desc' } })).result;
    expect(await latest('apollo')).toBe('ok');
    expect(await latest(SARA)).toBe('failed');

    sara.key = real;
    expect(await syncNow(SARA)).toMatchObject({ result: 'ok' });
    expect(await openAlerts('sync_failed')).toHaveLength(0);
    expect((await as(HIRA).get(`${API}/sales/tool-status`).expect(200)).body.apollo).toMatchObject({ connected: true, failing: false });
  });

  it('each account has its own key age: the 3-monthly reminder names the team and clears with a new key', async () => {
    await prisma.integrationConnection.update({ where: { tool: SARA }, data: { keySetAt: new Date(t.clock.now().getTime() - 91 * 86_400_000) } });
    await t.app.get(IntegrationAlertsService).evaluate();
    const due = await openAlerts('key_rotation');
    expect(due.map((a) => [a.tool, a.title])).toEqual([[SARA, 'The Apollo (Team Sara) master key is due to be changed']]);
    await t.stepUp(CTO);
    await as(CTO).post(`${API}/integrations/${SARA}/key`).send({ apiKey: sara.key }).expect(200);
    expect(await openAlerts('key_rotation')).toHaveLength(0);
  });
});

describe('Option B: removing an added account', () => {
  it('needs "confirm again"; its key is erased and its links closed, its history stays, and its name is not used again', async () => {
    const itemsBefore = await prisma.integrationItem.count({ where: { tool: SARA } });
    expect(itemsBefore).toBeGreaterThan(0);
    t.clock.advance(6 * 60_000); // the earlier "confirm again" (5 minutes) has run out
    expect((await as(CTO).delete(`${API}/integrations/${SARA}`).expect(403)).body.code).toBe('step_up_required');
    await as(OWNER).delete(`${API}/integrations/${SARA}`).expect(403);
    await t.stepUp(CTO);
    const removed = (await as(CTO).delete(`${API}/integrations/${SARA}`).expect(200)).body;
    expect(removed).toMatchObject({ tool: SARA, status: 'not_connected', removable: false, keyLast4: null });
    const row = await prisma.integrationConnection.findUniqueOrThrow({ where: { tool: SARA } });
    expect(row).toMatchObject({ secretEnc: null, enabled: false, removedById: ids[CTO] });
    expect(row.removedAt).not.toBeNull();
    expect(await prisma.integrationUserLink.count({ where: { tool: SARA, closedAt: null } })).toBe(0);
    expect(await prisma.integrationUserLink.count({ where: { tool: SARA } })).toBe(1);
    expect(await prisma.integrationItem.count({ where: { tool: SARA } })).toBe(itemsBefore);

    expect((await overview()).connections.map((c: { tool: string }) => c.tool)).toEqual(['apollo', 'millionverifier', 'mailboxes', 'hubspot']);
    await as(CTO).get(`${API}/integrations/${SARA}`).expect(404);
    await as(CTO).post(`${API}/integrations/${SARA}/sync-now`).expect(404);
    expect((await as(CTO).post(`${API}/integrations/apollo-accounts`).send({ label: 'sara', displayName: 'Team Sara Again' }).expect(409)).body.code).toBe('name_taken');
    // Kamran's seat is free again, and the first account is untouched
    expect((await as(CTO).get(`${API}/integrations/apollo`).expect(200)).body.connection).toMatchObject({ status: 'working', keyLast4: '1234' });
    expect(await t.app.get(SyncService).runDue()).toBeGreaterThanOrEqual(0);
    expect(await prisma.integrationSyncRun.count({ where: { tool: SARA, startedAt: { gt: row.removedAt! } } })).toBe(0);
  });
});

describe('MillionVerifier: results kept as given', () => {
  it('a disposable address is saved as disposable, a catch-all stays catch-all; neither is turned into invalid', async () => {
    tools.millionVerifier.results.set('dana@d-optb.test', 'disposable');
    tools.millionVerifier.results.set('ayesha@a-optb.test', 'catch_all');
    await connect('millionverifier', tools.millionVerifier.key);
    const result = (await as(HIRA).post(`${API}/sales/leads/verify`).send({ leadIds: [lead.a, lead.d] }).expect(200)).body;
    expect(result).toMatchObject({ checked: 2, results: { disposable: 1, catch_all: 1, invalid: 0 } });
    const rows = await prisma.salesLead.findMany({ where: { id: { in: [lead.a, lead.d] } }, select: { id: true, emailCheck: true, emailCheckedAt: true } });
    expect(Object.fromEntries(rows.map((r) => [r.id, r.emailCheck]))).toEqual({ [lead.a]: 'catch_all', [lead.d]: 'disposable' });
    expect(rows.every((r) => r.emailCheckedAt !== null)).toBe(true);
    // checking again within the recheck period spends nothing
    const again = (await as(HIRA).post(`${API}/sales/leads/verify`).send({ leadIds: [lead.a, lead.d] }).expect(200)).body;
    expect(again).toMatchObject({ checked: 0, skippedRecent: 2, creditsUsed: 0 });
  });
});
