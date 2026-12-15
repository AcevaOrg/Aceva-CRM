import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import type { OutboxEvent } from '@aceva/contracts';
import { companyDay } from '../src/common/pakistan-time';
import { HUBSPOT_WAIT } from '../src/integrations/connectors/hubspot.client';
import { TOOL_FETCH, type ToolFetch } from '../src/integrations/connectors/tool-http';
import { ConnectionsService } from '../src/integrations/connections.service';
import { IntegrationAlertsService } from '../src/integrations/integration-alerts.service';
import { SyncService } from '../src/integrations/sync.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { SalesMetricsService } from '../src/sales/sales-metrics.service';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 16, HubSpot slice 1 (docs/PLAN-HUBSPOT.md, AC1): the connection. Against the real database, with a pretend
 * HubSpot in place of the real one (no real call is ever made) and a wait that returns at once. Emails are not read from
 * HubSpot (plan, Appendix A), so nothing here is about emails except the fixed "not read from HubSpot" line. The tests
 * run in order.
 */
const API = '/api/v1';
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const HIRA = 'ACV-0009';
const DAY_MS = 86_400_000;

interface HubspotRequest {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

/** A pretend HubSpot: one Service Key, some owners, lists the key may be refused, and the daily limit headers. */
class FakeHubspot {
  readonly requests: HubspotRequest[] = [];
  key = 'pat-na1-hubspot-service-key-7788';
  owners = [
    { id: '101', email: 'hira@aceva.test', firstName: 'Hira', lastName: 'A', userId: 1 },
    { id: '102', email: 'kamran@aceva.test', firstName: 'Kamran', lastName: 'B', userId: 2 },
  ];
  /** object -> the scope HubSpot says is missing (a string that is not a clean scope name shows no scope). */
  denied = new Map<string, string>();
  down = false;
  /** How many answers are still "429 too many requests". */
  tooMany = 0;
  daily = { limit: 650_000, left: 649_990 };
  /** Every wait the client asked for. */
  readonly waits: Array<{ ms: number; why: string }> = [];

  readonly wait = async (ms: number, why: string): Promise<void> => {
    this.waits.push({ ms, why });
  };

  readonly fetch: ToolFetch = async (address, init) => {
    const url = new URL(address);
    if (url.hostname !== 'api.hubapi.com') throw new Error(`Unexpected host in a test: ${url.hostname}`);
    this.requests.push({ method: init.method, url, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const headers: Record<string, string> = { 'x-hubspot-ratelimit-daily': String(this.daily.limit), 'x-hubspot-ratelimit-daily-remaining': String(this.daily.left) };
    const send = (status: number, body: unknown) => ({ status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, text: async () => JSON.stringify(body) });
    // A real HubSpot may repeat what it was sent; so does this one, to prove the key is never copied anywhere.
    if (init.headers.Authorization !== `Bearer ${this.key}`) return send(401, { status: 'error', message: `Authentication failed for ${init.headers.Authorization}` });
    if (this.down) return send(500, { message: 'internal error' });
    if (this.tooMany > 0) {
      this.tooMany--;
      return send(429, { message: 'You have reached your limit' });
    }
    if (init.method === 'GET' && url.pathname === '/crm/v3/owners') return send(200, { results: this.owners });
    // A sync with a linked owner reads the deal pipelines (for stage names), as the real HubSpot answers them.
    if (init.method === 'GET' && url.pathname === '/crm/v3/pipelines/deals') return send(200, { results: [] });
    const search = /^\/crm\/v3\/objects\/(calls|meetings|contacts|deals)\/search$/.exec(url.pathname);
    if (init.method === 'POST' && search) {
      const scope = this.denied.get(search[1]);
      if (scope !== undefined) return send(403, { status: 'error', errors: [{ context: { requiredGranularScopes: [scope] } }] });
      return send(200, { results: [] });
    }
    return send(404, {});
  };
}

const hubspot = new FakeHubspot();
let t: TestApp;
let prisma: PrismaClient;
const ids: Record<string, string> = {};

const as = (who: string) => t.as(who);
const connection = () => prisma.integrationConnection.findUniqueOrThrow({ where: { tool: 'hubspot' } });
const overview = async () => (await as(CTO).get(`${API}/integrations`).expect(200)).body;
const view = async () => (await overview()).connections.find((c: { tool: string }) => c.tool === 'hubspot');
const syncNow = async () => (await as(CTO).post(`${API}/integrations/hubspot/sync-now`).expect(200)).body;
const openAlerts = (kind: string) => prisma.integrationAlert.findMany({ where: { tool: 'hubspot', kind, resolvedAt: null } });
const notificationsOf = (empId: string, type: string) => prisma.notification.findMany({ where: { recipientId: ids[empId], type }, orderBy: { createdAt: 'asc' } });
const lastRun = () => prisma.integrationSyncRun.findFirstOrThrow({ where: { tool: 'hubspot' }, orderBy: { startedAt: 'desc' } });
const saveKey = async (key: string) => {
  await t.stepUp(CTO);
  return (await as(CTO).post(`${API}/integrations/hubspot/key`).send({ apiKey: key }).expect(200)).body;
};

beforeAll(async () => {
  t = await createTestApp({ overrides: [{ provide: TOOL_FETCH, useValue: hubspot.fetch }, { provide: HUBSPOT_WAIT, useValue: hubspot.wait }] });
  await t.signInAll();
  prisma = createTestPrisma();
  for (const e of await prisma.employee.findMany({ select: { id: true, empId: true } })) ids[e.empId] = e.id;
}, 180000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('HubSpot (AC1.1) access and the overview', () => {
  it('lists HubSpot last, not connected, and the sales status has no hubspot field yet', async () => {
    const body = await overview();
    expect(body.connections.map((c: { tool: string }) => c.tool)).toEqual(['apollo', 'millionverifier', 'mailboxes', 'hubspot']);
    expect(body.connections.at(-1)).toMatchObject({ tool: 'hubspot', label: 'HubSpot', status: 'not_connected', keyLast4: null, keyRotationDueAt: null });
    const status = (await as(HIRA).get(`${API}/sales/tool-status`).expect(200)).body;
    expect(status).not.toHaveProperty('hubspot');
    expect(status).toHaveProperty('apollo');
  });

  it('a person cannot give a lead the HubSpot source (only the HubSpot sync can)', async () => {
    const res = await as(HIRA).post(`${API}/sales/leads`).send({ source: 'hubspot', fullName: 'Hub Spot', email: 'hub.spot@hubspot-source.test', company: { name: 'hubspot-source.test', website: 'hubspot-source.test' } }).expect(400);
    expect(JSON.stringify(res.body)).toContain('source');
    expect(await prisma.salesLead.count({ where: { emailNormalized: 'hub.spot@hubspot-source.test' } })).toBe(0);
  });

  it('a salesperson, the Owner and a logged-out user cannot save, test or change the key', async () => {
    for (const who of [HIRA, OWNER]) {
      await as(who).post(`${API}/integrations/hubspot/key`).send({ apiKey: hubspot.key }).expect(403);
      await as(who).post(`${API}/integrations/hubspot/test`).expect(403);
      await as(who).patch(`${API}/integrations/hubspot`).send({ status: 'on' }).expect(403);
      await as(who).post(`${API}/integrations/hubspot/sync-now`).expect(403);
    }
    await as(HIRA).get(`${API}/integrations/hubspot`).expect(403);
    await as(OWNER).get(`${API}/integrations/hubspot`).expect(200);
    await t.anonymous().post(`${API}/integrations/hubspot/key`).send({ apiKey: hubspot.key }).expect(401);
    await t.anonymous().get(`${API}/integrations`).expect(401);
    expect(hubspot.requests).toHaveLength(0);
  });
});

describe('HubSpot (AC1.1) saving the key', () => {
  it('needs "confirm again", and refuses a key with spaces or one that is too short', async () => {
    expect((await as(CTO).post(`${API}/integrations/hubspot/key`).send({ apiKey: hubspot.key }).expect(403)).body.code).toBe('step_up_required');
    await t.stepUp(CTO);
    await as(CTO).post(`${API}/integrations/hubspot/key`).send({ apiKey: 'has a space in it' }).expect(400);
    await as(CTO).post(`${API}/integrations/hubspot/key`).send({ apiKey: 'short' }).expect(400);
    expect((await connection()).secretEnc).toBeNull();
  });

  it('keeps only the last 4 characters in clear, encrypts the rest at once, audits it and tells the Director', async () => {
    const saved = await saveKey(hubspot.key);
    expect(saved).toMatchObject({ tool: 'hubspot', status: 'off', keyLast4: '7788', testedAt: null });
    expect(saved.keyRotationDueAt).not.toBeNull();
    const detail = (await as(CTO).get(`${API}/integrations/hubspot`).expect(200)).body;
    expect(JSON.stringify([saved, detail, await overview()])).not.toContain(hubspot.key);
    const row = await connection();
    expect(row.keyLast4).toBe('7788');
    expect(row.secretEnc).toMatch(/^[^:]+:[^:]+:[^:]+:[^:]+$/);
    expect(row.secretEnc).not.toContain(hubspot.key);
    const audit = await prisma.auditLog.findMany({ where: { action: 'integrations.key.saved', targetId: 'hubspot' } });
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(hubspot.key);
    // a changed key is a security matter: the Director is told, not the person who did it
    expect(await notificationsOf(DIRECTOR, 'security_alert')).toHaveLength(1);
    expect(await notificationsOf(CTO, 'security_alert')).toHaveLength(0);
  });

  it('the sales status shows hubspot once it has a key (saved, not working yet)', async () => {
    const status = (await as(HIRA).get(`${API}/sales/tool-status`).expect(200)).body;
    expect(status.hubspot).toEqual({ connected: false, failing: false, lastSuccessAt: null });
  });
});

describe('HubSpot (AC1.2, AC1.3) test connection and turning on', () => {
  it('cannot be turned on before a successful test (409 test_first)', async () => {
    expect((await as(CTO).patch(`${API}/integrations/hubspot`).send({ status: 'on' }).expect(409)).body.code).toBe('test_first');
    expect((await connection()).enabled).toBe(false);
  });

  it('a key HubSpot does not accept fails the test in safe words, and the key shows up nowhere', async () => {
    const real = hubspot.key;
    hubspot.key = 'another-key-HubSpot-would-accept-0000';
    const bad = (await as(CTO).post(`${API}/integrations/hubspot/test`).expect(200)).body;
    hubspot.key = real;
    expect(bad).toMatchObject({ ok: false, canRead: [], error: 'HubSpot did not accept the key' });
    expect(JSON.stringify(bad)).not.toContain(real);
    expect((await connection()).testedAt).toBeNull();
    expect((await as(CTO).patch(`${API}/integrations/hubspot`).send({ status: 'on' }).expect(409)).body.code).toBe('test_first');
    expect(JSON.stringify(await prisma.integrationRawResponse.findMany())).not.toContain(real);
  });

  it('a good test lists what the key can read, and always ends with the fixed emails line', async () => {
    const result = (await as(CTO).post(`${API}/integrations/hubspot/test`).expect(200)).body;
    expect(result).toMatchObject({ ok: true, error: null });
    expect(result.canRead).toEqual(['2 HubSpot owners', 'Calls', 'Meetings', 'New contacts', 'Deals (shown only, never counted)']);
    expect(result.cannotRead).toHaveLength(1);
    expect(result.cannotRead[0]).toMatch(/^Emails: not read from HubSpot/);
    expect((await connection()).testedAt).not.toBeNull();
    // owners first, then one one-record search per list; emails are never asked for
    const paths = hubspot.requests.slice(-6).map((r) => `${r.method} ${r.url.pathname}`);
    expect(paths).toEqual([
      'GET /crm/v3/owners',
      'GET /crm/v3/owners',
      'POST /crm/v3/objects/calls/search',
      'POST /crm/v3/objects/meetings/search',
      'POST /crm/v3/objects/contacts/search',
      'POST /crm/v3/objects/deals/search',
    ]);
    expect(hubspot.requests.some((r) => r.url.pathname.includes('emails'))).toBe(false);
    expect((hubspot.requests.at(-1)!.body as { limit: number }).limit).toBe(1);
  });

  it('a list the key is refused (403) goes in cannotRead with the missing scope; the rest stays readable', async () => {
    hubspot.denied.set('calls', 'crm.objects.calls.read');
    const result = (await as(CTO).post(`${API}/integrations/hubspot/test`).expect(200)).body;
    expect(result.ok).toBe(true);
    expect(result.canRead).toEqual(['2 HubSpot owners', 'Meetings', 'New contacts', 'Deals (shown only, never counted)']);
    expect(result.cannotRead).toHaveLength(2);
    expect(result.cannotRead[0]).toBe('Calls: the key needs the scope crm.objects.calls.read');
    expect(result.cannotRead[1]).toMatch(/^Emails: not read from HubSpot/);
  });

  it('a 403 that names no clean scope shows none, and several refused lists are all listed', async () => {
    hubspot.denied.set('calls', '<script>alert(1)</script>');
    hubspot.denied.set('deals', 'crm.objects.deals.read');
    const result = (await as(CTO).post(`${API}/integrations/hubspot/test`).expect(200)).body;
    expect(result.cannotRead).toEqual([
      'Calls: this key is not allowed to read them',
      'Deals (shown only, never counted): the key needs the scope crm.objects.deals.read',
      expect.stringMatching(/^Emails: not read from HubSpot/),
    ]);
    expect(JSON.stringify(result)).not.toContain('<script>');
    hubspot.denied.clear();
  });

  it('turned on after a test: it works, and the day it starts from is today\'s company day', async () => {
    expect((await as(CTO).post(`${API}/integrations/hubspot/test`).expect(200)).body.ok).toBe(true);
    // The test clock follows real time, so "now" on the server is somewhere between just before and just after the request.
    const before = t.clock.now().getTime();
    const on = (await as(CTO).patch(`${API}/integrations/hubspot`).send({ status: 'on', syncEveryMin: 15 }).expect(200)).body;
    const after = t.clock.now().getTime();
    expect(on).toMatchObject({ tool: 'hubspot', status: 'working', syncEveryMin: 15, connectedBy: { empId: CTO } });
    const row = await connection();
    expect(row.enabled).toBe(true);
    expect(row.syncFrom!.toISOString().slice(0, 10)).toBe(companyDay(t.clock.now()));
    // The first sync is due at once: the moment it was turned on (the same moment it was first connected).
    expect(row.nextSyncAt!.getTime()).toBeGreaterThanOrEqual(before);
    expect(row.nextSyncAt!.getTime()).toBeLessThanOrEqual(after);
    expect(row.nextSyncAt).toEqual(row.connectedAt);
    expect(await prisma.auditLog.count({ where: { action: 'integrations.changed', targetId: 'hubspot' } })).toBe(1);
    const status = (await as(HIRA).get(`${API}/sales/tool-status`).expect(200)).body;
    expect(status.hubspot).toMatchObject({ connected: true, failing: false });
  });
});

describe('HubSpot (AC1.4) a sync checks the key and keeps the daily limit', () => {
  it('a sync reads the owners, stores the daily limit, and keeps the answers without the key', async () => {
    const run = await syncNow();
    expect(run).toMatchObject({ result: 'ok', items: 0, attempt: 1, trigger: 'manual', error: null });
    expect(await view()).toMatchObject({ status: 'working', callsUsed: 10, callsLimit: 650_000 });
    const raw = await prisma.integrationRawResponse.findMany({ where: { tool: 'hubspot' } });
    expect(raw.length).toBeGreaterThan(0);
    expect(JSON.stringify(raw)).not.toContain(hubspot.key);
    // Kept with ids and paging, never a name (the HubSpot list in rules/redact.ts).
    expect(raw[0].body).toMatchObject({ results: expect.arrayContaining([expect.objectContaining({ id: '101', email: 'hira@aceva.test' })]) });
    expect(JSON.stringify(raw)).not.toContain('Hira');
    expect((await connection()).lastSuccessAt).not.toBeNull();
  });

  it('a wrong key fails the run in safe words; the key is in no response, raw answer or run error', async () => {
    const real = hubspot.key;
    hubspot.key = 'rotated-on-the-HubSpot-side-123456';
    const run = await syncNow();
    hubspot.key = real;
    expect(run).toMatchObject({ result: 'retrying', attempt: 1, error: 'HubSpot did not accept the key' });
    const everything = JSON.stringify([run, await prisma.integrationRawResponse.findMany(), await prisma.integrationSyncRun.findMany({ where: { tool: 'hubspot' } }), await prisma.integrationConnection.findMany(), await prisma.integrationAlert.findMany()]);
    expect(everything).not.toContain(real);
    expect(everything).not.toContain('rotated-on-the-HubSpot-side');
    expect(await syncNow()).toMatchObject({ result: 'ok', attempt: 2 });
    expect((await connection()).attempt).toBe(0);
  });
});

describe('HubSpot (AC1.5) a call limit inside a run', () => {
  it('a 429 is retried after 1 second and the run still works', async () => {
    hubspot.waits.length = 0;
    hubspot.tooMany = 1;
    expect(await syncNow()).toMatchObject({ result: 'ok', error: null });
    expect(hubspot.waits.filter((w) => w.why === 'rate_limited').map((w) => w.ms)).toEqual([1000]);
  });

  it('a 429 that does not stop is retried after 1, 2 and 4 seconds, then the run fails as rate limited', async () => {
    hubspot.waits.length = 0;
    hubspot.tooMany = 100;
    const run = await syncNow();
    hubspot.tooMany = 0;
    expect(run).toMatchObject({ result: 'retrying', attempt: 1, error: "HubSpot's call limit is used up for now" });
    expect(hubspot.waits.filter((w) => w.why === 'rate_limited').map((w) => w.ms)).toEqual([1000, 2000, 4000]);
    expect(await syncNow()).toMatchObject({ result: 'ok' });
  });
});

describe('HubSpot (AC1.6) when HubSpot does not answer', () => {
  it('tries again after 1, 5 and 15 minutes, then raises sync_failed to the CTO, and recovers', async () => {
    const sync = t.app.get(SyncService);
    const goodSync = (await connection()).lastSuccessAt!;
    hubspot.down = true;
    // The test clock follows real time: each run finishes between the clock read just before and just after it, and the
    // next try is counted from that exact finish time (kept on the run).
    const expectNextAfterFinish = async (from: number, to: number, minutes: number) => {
      const finished = (await lastRun()).finishedAt!.getTime();
      expect(finished).toBeGreaterThanOrEqual(from);
      expect(finished).toBeLessThanOrEqual(to);
      expect((await connection()).nextSyncAt!.getTime()).toBe(finished + minutes * 60_000);
    };
    let from = t.clock.now().getTime();
    expect(await syncNow()).toMatchObject({ result: 'retrying', attempt: 1, error: 'HubSpot is not working right now' });
    await expectNextAfterFinish(from, t.clock.now().getTime(), 1);
    for (const [minutes, result, attempt] of [[1, 'retrying', 2], [5, 'retrying', 3], [15, 'failed', 4]] as const) {
      t.clock.advance(minutes * 60_000 - 5_000);
      await sync.runDue();
      expect((await lastRun()).attempt).toBe(attempt - 1); // not yet due
      t.clock.advance(10_000);
      from = t.clock.now().getTime();
      await sync.runDue();
      const to = t.clock.now().getTime();
      expect(await lastRun()).toMatchObject({ result, attempt, trigger: 'retry' });
      if (attempt === 2) await expectNextAfterFinish(from, to, 5);
      if (attempt === 3) await expectNextAfterFinish(from, to, 15);
      if (attempt === 4) await expectNextAfterFinish(from, to, 15); // back to its normal rhythm (every 15 minutes)
    }
    const alerts = await openAlerts('sync_failed');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].title).toContain('HubSpot could not be synced');
    expect((await notificationsOf(CTO, 'sales_tool_problem')).some((n) => n.title.startsWith('HubSpot could not be synced'))).toBe(true);
    expect((await connection()).lastSuccessAt).toEqual(goodSync);
    expect((await view()).status).toBe('failing');
    expect((await as(HIRA).get(`${API}/sales/tool-status`).expect(200)).body.hubspot).toMatchObject({ connected: true, failing: true });

    hubspot.down = false;
    t.clock.advance(16 * 60_000);
    await sync.runDue();
    expect(await lastRun()).toMatchObject({ result: 'ok' });
    expect(await connection()).toMatchObject({ attempt: 0, failingSince: null, lastError: null });
    expect(await openAlerts('sync_failed')).toHaveLength(0);
    t.clock.reset();
  });
});

describe('HubSpot (AC1.7) read only', () => {
  it('every request in this file was a GET, or a POST to /search or /batch/read, with the key in the header only', () => {
    expect(hubspot.requests.length).toBeGreaterThan(20);
    for (const r of hubspot.requests) {
      expect(r.url.hostname).toBe('api.hubapi.com');
      if (r.method === 'POST') expect(/\/(search|batch\/read)$/.test(r.url.pathname), r.url.pathname).toBe(true);
      else expect(r.method).toBe('GET');
      expect(r.url.toString()).not.toContain(hubspot.key);
      expect(r.headers.Authorization).toMatch(/^Bearer \S+$/);
    }
  });
});

describe('HubSpot (AC1.8) the 3-monthly key reminder', () => {
  it('a key older than 90 days raises key_rotation for HubSpot; saving a new key clears it', async () => {
    expect(await openAlerts('key_rotation')).toHaveLength(0);
    await prisma.integrationConnection.update({ where: { tool: 'hubspot' }, data: { keySetAt: new Date(t.clock.now().getTime() - 91 * DAY_MS) } });
    await t.app.get(IntegrationAlertsService).evaluate();
    const due = await openAlerts('key_rotation');
    expect(due).toHaveLength(1);
    expect(due[0].title).toBe('The HubSpot Service Key is due to be changed');
    const shown = await view();
    expect(new Date(shown.keyRotationDueAt).getTime()).toBeLessThanOrEqual(t.clock.now().getTime());

    await saveKey(hubspot.key);
    expect(await openAlerts('key_rotation')).toHaveLength(0);
    await t.app.get(IntegrationAlertsService).evaluate();
    expect(await openAlerts('key_rotation')).toHaveLength(0);
  });

  it('a key 89 days old raises nothing, and the other tools are not touched by it', async () => {
    await prisma.integrationConnection.update({ where: { tool: 'hubspot' }, data: { keySetAt: new Date(t.clock.now().getTime() - 89 * DAY_MS) } });
    await t.app.get(IntegrationAlertsService).evaluate();
    expect(await openAlerts('key_rotation')).toHaveLength(0);
    expect(await prisma.integrationAlert.count({ where: { kind: 'key_rotation', resolvedAt: null } })).toBe(0);
  });
});

/**
 * Slice 2 (AC2): HubSpot owners and linking. These run after everything above and share its state: the connection is
 * turned on (done again here if a changed key left it off), owners 101 and 102 are already known and unlinked.
 */
const KAMRAN = 'ACV-0012';
const SAAD = 'ACV-0014';
const DEV = 'ACV-0006';

interface UserRow {
  externalUserId: string;
  name: string;
  email: string;
  linkedTo: { empId: string } | null;
  gone: boolean;
  waitingItems: number;
  suggestedEmpId: string | null;
}
const usersOf = async (tool: string, who = CTO): Promise<UserRow[]> => (await as(who).get(`${API}/integrations/${tool}/users`).expect(200)).body;
const userRow = async (externalUserId: string): Promise<UserRow> => (await usersOf('hubspot')).find((u) => u.externalUserId === externalUserId)!;
const putLink = (owner: string, empId: string | null, who = CTO) => as(who).put(`${API}/integrations/hubspot/users/${owner}`).send({ empId });
const alertsFor = (subject: string, kind = 'unlinked_user') => prisma.integrationAlert.findMany({ where: { tool: 'hubspot', kind, subject, resolvedAt: null } });
const hubspotLinks = (externalUserId: string) => prisma.integrationUserLink.findMany({ where: { tool: 'hubspot', externalUserId }, orderBy: { linkedAt: 'asc' } });
const told = () => prisma.notification.findMany({ where: { recipientId: ids[CTO], title: { contains: 'not linked: New Owner' } } });
const ensureOn = async () => {
  if ((await connection()).enabled) return;
  await t.stepUp(CTO);
  await as(CTO).post(`${API}/integrations/hubspot/test`).expect(200);
  await as(CTO).patch(`${API}/integrations/hubspot`).send({ status: 'on', syncEveryMin: 15 }).expect(200);
};

describe('HubSpot (AC2.1) owners are saved as tool users', () => {
  it('stores each active owner with the owner id as its external id (email lower-cased); an archived owner is left out', async () => {
    await ensureOn();
    hubspot.owners = [
      // the same person as the seeded salesperson ACV-0009 (hira@acevatech.com), in other letter case
      { id: '101', email: 'Hira@AcevaTech.COM', firstName: 'Hira', lastName: 'A', userId: 1 },
      { id: '102', email: 'kamran@aceva.test', firstName: 'Kamran', lastName: 'B', userId: 2 },
      { id: '103', email: 'new.owner@aceva.test', firstName: 'New', lastName: 'Owner', userId: 3 },
      { id: '104', email: 'archived.owner@aceva.test', firstName: 'Old', lastName: 'Owner', userId: 4, archived: true } as never,
      { id: '105', email: 'two.owner@aceva.test', firstName: 'Two', lastName: 'Owner', userId: 5 },
    ];
    expect(await syncNow()).toMatchObject({ result: 'ok', error: null });
    const rows = await prisma.integrationToolUser.findMany({ where: { tool: 'hubspot' }, orderBy: { externalUserId: 'asc' } });
    expect(rows.map((r) => r.externalUserId)).toEqual(['101', '102', '103', '105']);
    expect(rows.find((r) => r.externalUserId === '101')).toMatchObject({ name: 'Hira A', email: 'hira@acevatech.com', goneAt: null });
    expect(rows.find((r) => r.externalUserId === '103')).toMatchObject({ name: 'New Owner', email: 'new.owner@aceva.test', goneAt: null });
    expect(rows.every((r) => r.goneAt === null)).toBe(true);
  });

  it('a new owner nobody is linked to raises exactly one unlinked_user alert for the CTO, and a later sync raises no second one', async () => {
    const first = await alertsFor('103');
    expect(first).toHaveLength(1);
    expect(first[0].title).toContain('not linked: New Owner');
    expect(await told()).toHaveLength(1);
    const before = await prisma.integrationAlert.count({ where: { tool: 'hubspot', kind: 'unlinked_user' } });
    expect(await syncNow()).toMatchObject({ result: 'ok' });
    expect(await alertsFor('103')).toHaveLength(1);
    expect(await prisma.integrationAlert.count({ where: { tool: 'hubspot', kind: 'unlinked_user' } })).toBe(before);
    expect(await told()).toHaveLength(1);
    expect(await alertsFor('104')).toHaveLength(0);
  });

  it('an owner HubSpot no longer lists gets gone=true and its alert is closed; a returning owner is not gone any more', async () => {
    const all = hubspot.owners;
    hubspot.owners = all.filter((o) => o.id !== '102');
    expect(await syncNow()).toMatchObject({ result: 'ok' });
    expect(await userRow('102')).toMatchObject({ gone: true, linkedTo: null });
    expect((await prisma.integrationToolUser.findUniqueOrThrow({ where: { tool_externalUserId: { tool: 'hubspot', externalUserId: '102' } } })).goneAt).not.toBeNull();
    expect(await alertsFor('102')).toHaveLength(0);
    expect(await userRow('101')).toMatchObject({ gone: false });
    // the others are untouched
    expect(await alertsFor('103')).toHaveLength(1);

    hubspot.owners = all;
    expect(await syncNow()).toMatchObject({ result: 'ok' });
    expect(await userRow('102')).toMatchObject({ gone: false });
    // it was known before, so being listed again is not a new owner
    expect(await alertsFor('102')).toHaveLength(0);
  });

  it('an owner that turns archived is gone too, and HubSpot items never reach another tool\'s users', async () => {
    const all = hubspot.owners;
    hubspot.owners = all.map((o) => (o.id === '105' ? ({ ...o, archived: true } as never) : o));
    expect(await syncNow()).toMatchObject({ result: 'ok' });
    expect(await userRow('105')).toMatchObject({ gone: true });
    hubspot.owners = all;
    expect(await syncNow()).toMatchObject({ result: 'ok' });
    expect(await userRow('105')).toMatchObject({ gone: false });
    expect(await prisma.integrationToolUser.count({ where: { tool: { not: 'hubspot' }, externalUserId: { in: ['101', '102', '103', '105'] } } })).toBe(0);
  });
});

describe('HubSpot (AC2.2) a suggested link, never an automatic one', () => {
  it('suggests the salesperson whose work email matches the owner email (any letter case), and null for the others; nothing is linked', async () => {
    const rows = await usersOf('hubspot');
    const by = Object.fromEntries(rows.map((r) => [r.externalUserId, r]));
    expect(by['101'].suggestedEmpId).toBe(HIRA);
    expect(by['102'].suggestedEmpId).toBeNull(); // kamran@aceva.test is nobody's work email
    expect(by['103'].suggestedEmpId).toBeNull();
    expect(by['105'].suggestedEmpId).toBeNull();
    expect(rows.every((r) => r.linkedTo === null)).toBe(true);
    expect(await prisma.integrationUserLink.count({ where: { tool: 'hubspot' } })).toBe(0);
    // reading the list again changes nothing
    await usersOf('hubspot');
    expect(await prisma.integrationUserLink.count({ where: { tool: 'hubspot' } })).toBe(0);
  });

  it('only the CTO and the Director see the users; a salesperson and a logged-out user do not', async () => {
    await as(HIRA).get(`${API}/integrations/hubspot/users`).expect(403);
    await t.anonymous().get(`${API}/integrations/hubspot/users`).expect(401);
    await as(HIRA).put(`${API}/integrations/hubspot/users/101`).send({ empId: HIRA }).expect(403);
    await t.anonymous().put(`${API}/integrations/hubspot/users/101`).send({ empId: HIRA }).expect(401);
    expect(await prisma.integrationUserLink.count({ where: { tool: 'hubspot' } })).toBe(0);
  });

  it('a suggestion is not given for a non-Sales person with that email', async () => {
    // Fahad (dev, ACV-0006) is not in Sales: an owner with his email gets no suggestion
    hubspot.owners = [...hubspot.owners, { id: '107', email: 'FAHAD@acevatech.com', firstName: 'Fahad', lastName: 'K', userId: 7 }];
    expect(await syncNow()).toMatchObject({ result: 'ok' });
    expect((await userRow('107')).suggestedEmpId).toBeNull();
    expect((await userRow('101')).suggestedEmpId).toBe(HIRA);
  });

  it('the suggestion is only a hint: linking is done by the PUT, and then the owner has no suggestion', async () => {
    const linked = (await putLink('101', HIRA).expect(200)).body;
    expect(linked).toMatchObject({ externalUserId: '101', linkedTo: { empId: HIRA }, suggestedEmpId: null });
    const links = await hubspotLinks('101');
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ employeeId: ids[HIRA], closedAt: null, linkedById: ids[CTO] });
    expect((await userRow('101')).suggestedEmpId).toBeNull();
    expect(await alertsFor('101')).toHaveLength(0);
    expect(await prisma.auditLog.count({ where: { action: 'integrations.user.linked', targetId: 'hubspot' } })).toBe(1);
  });

  it('Apollo users never get a suggestion, even with a matching email', async () => {
    await prisma.integrationToolUser.createMany({
      data: [
        { tool: 'apollo', externalUserId: 'ap-hira', name: 'Hira (Apollo)', email: 'hira@acevatech.com', firstSeenAt: new Date(), lastSeenAt: new Date() },
        { tool: 'apollo', externalUserId: 'ap-saad', name: 'Saad (Apollo)', email: 'saad@acevatech.com', firstSeenAt: new Date(), lastSeenAt: new Date() },
      ],
    });
    const rows = await usersOf('apollo');
    expect(rows.map((r) => r.externalUserId).sort()).toEqual(['ap-hira', 'ap-saad']);
    expect(rows.every((r) => r.suggestedEmpId === null)).toBe(true);
    expect(rows.every((r) => r.linkedTo === null)).toBe(true);
  });
});

describe('HubSpot (AC2.3) one HubSpot seat per person, people in Sales only', () => {
  it('a person outside Sales gets 400 not_sales, and nothing is linked', async () => {
    expect((await putLink('103', DEV).expect(400)).body.code).toBe('not_sales');
    await putLink('no-such-owner', HIRA).expect(404);
    expect(await hubspotLinks('103')).toHaveLength(0);
  });

  it('a second HubSpot owner for the same person gets 409 already_linked', async () => {
    const res = await putLink('103', HIRA).expect(409);
    expect(res.body.code).toBe('already_linked');
    expect(JSON.stringify(res.body)).toContain('already linked to another HubSpot owner');
    expect(await hubspotLinks('103')).toHaveLength(0);
    expect(await userRow('103')).toMatchObject({ linkedTo: null });
    // the first owner still holds the seat
    expect(await userRow('101')).toMatchObject({ linkedTo: { empId: HIRA } });
  });

  it('linking the same owner to the same person again changes nothing', async () => {
    await putLink('101', HIRA).expect(200);
    expect(await hubspotLinks('101')).toHaveLength(1);
  });

  it('a person who also holds an Apollo seat can be linked to a HubSpot owner (different tools)', async () => {
    await prisma.integrationUserLink.create({ data: { tool: 'apollo', externalUserId: 'ap-saad', employeeId: ids[SAAD], linkedAt: new Date(), linkedById: ids[CTO] } });
    const res = await putLink('103', SAAD).expect(200);
    expect(res.body).toMatchObject({ externalUserId: '103', linkedTo: { empId: SAAD } });
    expect(await prisma.integrationUserLink.count({ where: { employeeId: ids[SAAD], closedAt: null } })).toBe(2);
    expect(await alertsFor('103')).toHaveLength(0);
  });

  it('a person who already holds a HubSpot seat is not suggested for another owner', async () => {
    hubspot.owners = [...hubspot.owners, { id: '106', email: 'SAAD@AcevaTech.com', firstName: 'Saad', lastName: 'Second', userId: 6 }];
    expect(await syncNow()).toMatchObject({ result: 'ok' });
    expect(await userRow('106')).toMatchObject({ linkedTo: null, suggestedEmpId: null });
    // an owner whose email matches a salesperson with no seat yet is still suggested
    hubspot.owners = [...hubspot.owners, { id: '108', email: 'Kamran@ACEVATECH.com', firstName: 'Kamran', lastName: 'J', userId: 8 }];
    expect(await syncNow()).toMatchObject({ result: 'ok' });
    expect((await userRow('108')).suggestedEmpId).toBe(KAMRAN);
    expect((await userRow('106')).suggestedEmpId).toBeNull();
  });

  it('closing a link frees the seat: the person can then be linked to another owner', async () => {
    const closed = (await putLink('103', null).expect(200)).body;
    expect(closed).toMatchObject({ linkedTo: null });
    expect((await hubspotLinks('103'))[0]).toMatchObject({ closeReason: 'unlinked' });
    await putLink('106', SAAD).expect(200);
    expect(await userRow('106')).toMatchObject({ linkedTo: { empId: SAAD } });
    // 103 is nobody's now: it is back in the CTO's list
    await putLink('103', KAMRAN).expect(200);
    await putLink('103', null).expect(200);
    expect((await hubspotLinks('103')).map((l) => l.closeReason)).toEqual(['unlinked', 'unlinked']);
  });
});

describe('HubSpot (AC2.4) items that arrived while the owner was unlinked are assigned on link', () => {
  const callRange = () => ({ gte: new Date(t.clock.now().getTime() - 2 * DAY_MS), lt: new Date(t.clock.now().getTime() + 60 * 60_000) });
  const metrics = () => t.app.get(SalesMetricsService);

  it('hubspot calls of an unlinked owner wait with no employee and are counted for nobody', async () => {
    const at = (hoursAgo: number) => new Date(t.clock.now().getTime() - hoursAgo * 3_600_000);
    await prisma.integrationItem.createMany({
      data: [
        { tool: 'hubspot', externalId: 'call:wait-1', kind: 'call', occurredAt: at(3), externalUserId: '105', employeeId: null },
        { tool: 'hubspot', externalId: 'call:wait-2', kind: 'call', occurredAt: at(2), externalUserId: '105', employeeId: null },
        // another owner nobody knows: must stay waiting after 105 is linked
        { tool: 'hubspot', externalId: 'call:other-1', kind: 'call', occurredAt: at(1), externalUserId: '999', employeeId: null },
      ],
    });
    expect(await userRow('105')).toMatchObject({ linkedTo: null, waitingItems: 2 });
    expect(await metrics().countContacts(ids[KAMRAN], 'call', callRange())).toBe(0);
    expect((await as(CTO).get(`${API}/integrations/unmatched`).expect(200)).body.length).toBeGreaterThanOrEqual(3);
  });

  it('linking the owner assigns its waiting items to the person, with the time it was assigned, and they count', async () => {
    const res = (await putLink('105', KAMRAN).expect(200)).body;
    expect(res).toMatchObject({ externalUserId: '105', linkedTo: { empId: KAMRAN }, waitingItems: 0 });
    const items = await prisma.integrationItem.findMany({ where: { tool: 'hubspot', externalUserId: '105' }, orderBy: { externalId: 'asc' } });
    expect(items).toHaveLength(2);
    for (const i of items) {
      expect(i.employeeId).toBe(ids[KAMRAN]);
      expect(i.assignedAt).not.toBeNull();
      expect(i.kind).toBe('call');
    }
    expect(await metrics().countContacts(ids[KAMRAN], 'call', callRange())).toBe(2);
    expect(await alertsFor('105')).toHaveLength(0);
  });

  it('an item of an owner who is still not linked stays waiting', async () => {
    const other = await prisma.integrationItem.findUniqueOrThrow({ where: { tool_externalId: { tool: 'hubspot', externalId: 'call:other-1' } } });
    expect(other).toMatchObject({ employeeId: null, assignedAt: null });
    expect(await metrics().countContacts(ids[HIRA], 'call', callRange())).toBe(0);
  });

  it('linking again, or running a sync, does not assign or count anything twice', async () => {
    await putLink('105', KAMRAN).expect(200);
    expect(await syncNow()).toMatchObject({ result: 'ok' });
    expect(await metrics().countContacts(ids[KAMRAN], 'call', callRange())).toBe(2);
    expect(await prisma.integrationItem.count({ where: { tool: 'hubspot', employeeId: ids[KAMRAN] } })).toBe(2);
  });
});

describe('HubSpot (AC2.5) when a salesperson leaves', () => {
  it('the HubSpot link closes as employee_left, the history stays, and the CTO is told the seat has nobody', async () => {
    const counted = await prisma.integrationItem.count({ where: { employeeId: ids[KAMRAN] } });
    expect(counted).toBe(2);
    expect(await alertsFor('105')).toHaveLength(0);
    await prisma.employee.update({ where: { id: ids[KAMRAN] }, data: { status: 'left' } });
    const event = { id: crypto.randomUUID(), type: 'employee.offboarded', version: 1, actor: 'system', occurredAt: new Date().toISOString(), payload: { empId: KAMRAN, lastWorkingDay: companyDay(t.clock.now()), managerEmpId: DIRECTOR } } as OutboxEvent;
    await t.app.get(PrismaService).$transaction((tx) => t.app.get(ConnectionsService).onOffboarded(event, tx));

    const links = await hubspotLinks('105');
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ employeeId: ids[KAMRAN], closeReason: 'employee_left' });
    expect(links[0].closedAt).not.toBeNull();
    // their work stays theirs
    expect(await prisma.integrationItem.count({ where: { employeeId: ids[KAMRAN] } })).toBe(counted);
    expect(await userRow('105')).toMatchObject({ linkedTo: null });
    const alerts = await alertsFor('105');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].title).toContain('has nobody linked now');
    // the other people's HubSpot links are untouched
    expect(await userRow('101')).toMatchObject({ linkedTo: { empId: HIRA } });
    expect(await userRow('106')).toMatchObject({ linkedTo: { empId: SAAD } });
  });

  it('the person who left cannot be linked again, and the same event twice does nothing more', async () => {
    expect((await putLink('105', KAMRAN).expect(400)).body.code).toBe('unknown_employee');
    const event = { id: crypto.randomUUID(), type: 'employee.offboarded', version: 1, actor: 'system', occurredAt: new Date().toISOString(), payload: { empId: KAMRAN, lastWorkingDay: companyDay(t.clock.now()), managerEmpId: DIRECTOR } } as OutboxEvent;
    await t.app.get(PrismaService).$transaction((tx) => t.app.get(ConnectionsService).onOffboarded(event, tx));
    expect(await hubspotLinks('105')).toHaveLength(1);
    expect(await alertsFor('105')).toHaveLength(1);
  });

  it('a new person can take the seat, and the waiting work of that owner goes to them', async () => {
    await prisma.integrationItem.create({ data: { tool: 'hubspot', externalId: 'call:after-leave', kind: 'call', occurredAt: new Date(t.clock.now().getTime() + 60_000), externalUserId: '105', employeeId: null } });
    // not assigned to the person who left: a new item belongs to whoever holds the seat now, and nobody does
    expect((await userRow('105')).waitingItems).toBe(1);
    await putLink('105', HIRA).expect(409); // Hira already holds owner 101
    await putLink('101', null).expect(200);
    await putLink('105', HIRA).expect(200);
    const item = await prisma.integrationItem.findUniqueOrThrow({ where: { tool_externalId: { tool: 'hubspot', externalId: 'call:after-leave' } } });
    expect(item.employeeId).toBe(ids[HIRA]);
    expect(await alertsFor('105')).toHaveLength(0);
    // the leaver's old items did not move
    expect(await prisma.integrationItem.count({ where: { employeeId: ids[KAMRAN] } })).toBe(2);
  });
});
