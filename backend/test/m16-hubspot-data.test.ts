import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { ActivityRecorder } from '../src/activity/activity-recorder.service';
import { addDays, companyDay, companyDayRange, companyMonth, pkDate, pkInstant } from '../src/common/pakistan-time';
import { HUBSPOT_WAIT } from '../src/integrations/connectors/hubspot.client';
import { TOOL_FETCH, type ToolFetch } from '../src/integrations/connectors/tool-http';
import { SyncService } from '../src/integrations/sync.service';
import { SalesMetricsService } from '../src/sales/sales-metrics.service';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { FakeTools } from './helpers/sales-tools';

/**
 * Module 16, HubSpot slices 4 to 6 (docs/PLAN-HUBSPOT.md): calls and meetings (AC3.6 to AC3.9 for calls, AC4), new contacts
 * that become leads (AC5) and deals shown read-only (AC6). Against the real database, with a pretend HubSpot (and a
 * pretend Apollo for the "same call" checks) in place of the real ones, and a wait that returns at once. HubSpot emails are
 * not read (plan, Appendix A). The tests run in order and share their state.
 */
const API = '/api/v1';
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003'; // the sales manager
const CTO = 'ACV-0004';
const FINANCE = 'ACV-0010';
const HIRA = 'ACV-0009';
const KAMRAN = 'ACV-0012';
const SAAD = 'ACV-0014';
const SECRET_TEXT = 'TOP-SECRET-CALL-NOTES';
const MIN = 60_000;

// ------------------------------------------------------------------------------------------------ the pretend HubSpot

type Props = Record<string, string | undefined>;
interface Rec {
  id: string;
  properties: Props;
}
interface HubspotRequest {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}
interface Filter {
  propertyName: string;
  operator: string;
  value?: string;
  values?: string[];
}

/** HubSpot sends times as ISO text or as milliseconds in text. */
const stamp = (v: string | undefined): number | null => {
  if (v === undefined || v === '') return null;
  const n = /^\d+$/.test(v) ? Number(v) : Date.parse(v);
  return Number.isNaN(n) ? null : n;
};

/**
 * A pretend HubSpot: owners, calls, meetings, contacts and deals as records with properties; searches that honour the
 * filters (GTE on a time property, EQ, IN) and return only the properties asked for; v4 associations; contact batch
 * reads; the deal pipelines; and a 403 per list. Anything else it does not know is written down in `unexpected`.
 */
class FakeHubspot {
  readonly requests: HubspotRequest[] = [];
  readonly unexpected: string[] = [];
  key = 'pat-na1-hubspot-data-key-4455';
  owners = [
    { id: '101', email: 'hira@acevatech.com', firstName: 'Hira', lastName: 'A', userId: 1 },
    { id: '102', email: 'kamran@acevatech.com', firstName: 'Kamran', lastName: 'B', userId: 2 },
  ];
  calls: Rec[] = [];
  meetings: Rec[] = [];
  contacts: Rec[] = [];
  deals: Rec[] = [];
  /** call or meeting id -> the ids of its associated contacts. */
  readonly assoc = { calls: new Map<string, string[]>(), meetings: new Map<string, string[]>() };
  pipelines = [
    {
      id: 'default',
      label: 'Sales Pipeline',
      stages: [
        { id: 'appointmentscheduled', label: 'Appointment Scheduled' },
        { id: 'contractsent', label: 'Contract Sent' },
        { id: 'closedwon', label: 'Closed Won' },
      ],
    },
  ];
  /** What is refused with a 403: calls, meetings, contacts, deals (the searches), associations, contacts-batch, pipelines. */
  readonly denied = new Map<string, string>();

  readonly wait = async (): Promise<void> => {};

  readonly fetch: ToolFetch = async (address, init) => {
    const url = new URL(address);
    if (url.hostname !== 'api.hubapi.com') throw new Error(`Unexpected host in a test: ${url.hostname}`);
    const body: unknown = init.body ? JSON.parse(init.body) : undefined;
    this.requests.push({ method: init.method, url, headers: init.headers, body });
    const headers: Record<string, string> = { 'x-hubspot-ratelimit-daily': '650000', 'x-hubspot-ratelimit-daily-remaining': '649000' };
    const send = (status: number, answer: unknown) => ({ status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, text: async () => JSON.stringify(answer) });
    const refuse = (what: string) => (this.denied.has(what) ? send(403, { status: 'error', errors: [{ context: { requiredGranularScopes: [this.denied.get(what)] } }] }) : null);
    if (init.headers.Authorization !== `Bearer ${this.key}`) return send(401, { status: 'error', message: 'Authentication failed' });
    const path = url.pathname;

    if (init.method === 'GET' && path === '/crm/v3/owners') return send(200, { results: this.owners });
    if (init.method === 'GET' && path === '/crm/v3/pipelines/deals') return refuse('pipelines') ?? send(200, { results: this.pipelines });

    const search = /^\/crm\/v3\/objects\/(calls|meetings|contacts|deals)\/search$/.exec(path);
    if (init.method === 'POST' && search) {
      const object = search[1] as 'calls' | 'meetings' | 'contacts' | 'deals';
      const denied = refuse(object);
      if (denied) return denied;
      const q = body as { filterGroups: Array<{ filters: Filter[] }>; properties: string[] };
      const holds = (rec: Rec, f: Filter): boolean => {
        const v = rec.properties[f.propertyName];
        if (f.operator === 'GTE') {
          const n = stamp(v);
          return n !== null && n >= Number(f.value);
        }
        if (f.operator === 'EQ') return v === f.value;
        if (f.operator === 'IN') return v !== undefined && (f.values ?? []).includes(v);
        this.unexpected.push(`filter ${f.operator}`);
        return false;
      };
      const results = this[object].filter((r) => q.filterGroups.some((g) => g.filters.every((f) => holds(r, f)))).map((r) => ({ id: r.id, properties: pick(r.properties, q.properties) }));
      return send(200, { results });
    }

    const associations = /^\/crm\/v4\/associations\/(calls|meetings)\/contacts\/batch\/read$/.exec(path);
    if (init.method === 'POST' && associations) {
      const denied = refuse('associations');
      if (denied) return denied;
      const map = this.assoc[associations[1] as 'calls' | 'meetings'];
      const inputs = (body as { inputs: Array<{ id: string }> }).inputs;
      const results = inputs.filter((i) => map.has(i.id)).map((i) => ({ from: { id: i.id }, to: map.get(i.id)!.map((c) => ({ toObjectId: Number(c), associationTypes: [] })) }));
      return send(200, { status: 'COMPLETE', results });
    }

    if (init.method === 'POST' && path === '/crm/v3/objects/contacts/batch/read') {
      const denied = refuse('contacts-batch');
      if (denied) return denied;
      const q = body as { inputs: Array<{ id: string }>; properties: string[] };
      const results = this.contacts.filter((c) => q.inputs.some((i) => i.id === c.id)).map((c) => ({ id: c.id, properties: pick(c.properties, q.properties) }));
      return send(200, { status: 'COMPLETE', results });
    }

    this.unexpected.push(`${init.method} ${path}`);
    return send(404, {});
  };
}

/** Like the real HubSpot, only the properties asked for come back (so a note or a subject that is never asked for never does). */
function pick(properties: Props, wanted: string[] | undefined): Props {
  return Object.fromEntries((wanted ?? []).filter((k) => properties[k] !== undefined).map((k) => [k, properties[k]]));
}

const hubspot = new FakeHubspot();
const tools = new FakeTools();
/** One TOOL_FETCH for the app: HubSpot's host goes to the pretend HubSpot, everything else (Apollo) to the pretend Apollo. */
const fetchAny: ToolFetch = (address, init) => (new URL(address).hostname === 'api.hubapi.com' ? hubspot.fetch(address, init) : tools.fetch(address, init));

let t: TestApp;
let prisma: PrismaClient;
let today = '';
const ids: Record<string, string> = {};
const lead: Record<string, string> = {};
let dealA = '';
let dealB = '';
let seq = 1000;

const as = (who: string) => t.as(who);
const metrics = () => t.app.get(SalesMetricsService);
const syncHubspot = async () => (await as(CTO).post(`${API}/integrations/hubspot/sync-now`).expect(200)).body;
const syncApollo = async () => (await as(CTO).post(`${API}/integrations/apollo/sync-now`).expect(200)).body;
/** A call with no contact email waits this long for HubSpot to attach one (sync.service.ts, HUBSPOT_CONTACT_GRACE_MS). */
const CONTACT_WAIT_MIN = 120;
/**
 * A HubSpot sync as if `minutes` had passed (by default just past the 2-hour wait for a call's contact), then the clock is
 * moved back. It is run on the service, not over HTTP: a login session would not last that long.
 */
const syncHubspotLater = async (minutes = CONTACT_WAIT_MIN + 1) => {
  const cto = await prisma.employee.findUniqueOrThrow({ where: { empId: CTO }, include: { level: true, role: true } });
  t.clock.advance(minutes * MIN);
  try {
    return await t.app.get(SyncService).syncNow({ id: cto.id, empId: cto.empId, fullName: cto.fullName, levelNumber: cto.level.number, roleKey: cto.role.key }, 'hubspot', { ip: null, userAgent: 'test' });
  } finally {
    t.clock.advance(-minutes * MIN);
  }
};
const ago = (minutes: number) => new Date(t.clock.now().getTime() - minutes * MIN);
const range = (day: string) => {
  const r = companyDayRange(day);
  return { gte: r.start, lt: r.end };
};
const callsOf = (empId: string, day = today) => metrics().countContacts(ids[empId], 'call', range(day));
const activity = async (who: string, day?: string) => (await as(who).get(`${API}/sales/tool-activity${day ? `?day=${day}` : ''}`).expect(200)).body;
const progress = async (who: string) => (await as(who).get(`${API}/sales/progress`).expect(200)).body;
const stageOf = async (dealId: string) => (await prisma.salesDeal.findUniqueOrThrow({ where: { id: dealId } })).stage;
const version = async (dealId: string) => (await prisma.salesDeal.findUniqueOrThrow({ where: { id: dealId } })).version;
const item = (tool: string, externalId: string) => prisma.integrationItem.findUnique({ where: { tool_externalId: { tool, externalId } } });
const timeline = async (who: string, leadId: string) => (await as(who).get(`${API}/sales/leads/${leadId}/activities`).expect(200)).body as Array<{ kind: string; source: string; summary: string; actor: { empId: string } }>;
const leadsByEmail = (email: string) => prisma.salesLead.findMany({ where: { emailNormalized: email } });
const newDeal = async (who: string, leadId: string, value = '1000.00') =>
  (await as(who).post(`${API}/sales/deals`).send({ leadId, service: 'website', value, currency: 'PKR', expectedClose: addDays(today, 30), nextStep: 'Send the first email', nextStepDate: today }).expect(201)).body.id as string;
const newLead = async (who: string, key: string, name: string, email: string) => {
  lead[key] = (await as(who).post(`${API}/sales/leads`).send({ source: 'linkedin', fullName: name, email, company: { name: `${name} Co`, website: `${key}-hsd.test` } }).expect(201)).body.id;
};

/** A contact for an email (old, with no owner, so it never becomes a lead itself); the same one for the same email. */
const contactFor = (email: string): string => {
  const found = hubspot.contacts.find((c) => c.properties.email === email);
  if (found) return found.id;
  const id = String(++seq);
  hubspot.contacts.push({ id, properties: { email, createdate: ago(60 * 24 * 60).toISOString(), hs_lastmodifieddate: ago(60 * 24 * 60).toISOString() } });
  return id;
};
interface CallOptions {
  at: Date;
  owner?: string;
  status?: string;
  direction?: string;
  created?: Date;
  /** The email of the associated contact (none: the call has no contact). */
  email?: string | null;
}
const addCall = (o: CallOptions): string => {
  const id = String(++seq);
  hubspot.calls.push({
    id,
    properties: {
      hs_timestamp: o.at.toISOString(),
      hs_createdate: (o.created ?? o.at).toISOString(),
      hs_lastmodifieddate: ago(0).toISOString(),
      hubspot_owner_id: o.owner ?? '101',
      hs_call_direction: o.direction ?? 'OUTBOUND',
      hs_call_status: o.status ?? 'COMPLETED',
      hs_call_body: SECRET_TEXT, // the pretend HubSpot only sends what is asked for, and this is never asked for
      hs_call_title: SECRET_TEXT,
    },
  });
  if (o.email) hubspot.assoc.calls.set(id, [contactFor(o.email)]);
  return id;
};
const addMeeting = (o: { start?: string; at: Date; owner?: string; outcome?: string; email?: string | null; created?: Date }): string => {
  const id = String(++seq);
  hubspot.meetings.push({
    id,
    properties: {
      hs_timestamp: o.at.toISOString(),
      hs_meeting_start_time: o.start,
      hs_createdate: (o.created ?? o.at).toISOString(),
      hs_lastmodifieddate: ago(0).toISOString(),
      hubspot_owner_id: o.owner ?? '101',
      hs_meeting_outcome: o.outcome ?? 'SCHEDULED',
      hs_meeting_body: SECRET_TEXT,
    },
  });
  if (o.email) hubspot.assoc.meetings.set(id, [contactFor(o.email)]);
  return id;
};
const addContact = (o: { id?: string; email: string; first?: string; last?: string; owner: string; optout?: string; company?: string; created?: Date; addedBy?: string; file?: string }): string => {
  const id = o.id ?? String(++seq);
  hubspot.contacts.push({
    id,
    properties: {
      email: o.email,
      firstname: o.first ?? 'Imported',
      lastname: o.last ?? 'Person',
      jobtitle: 'Founder',
      company: o.company ?? `${o.email} Co`,
      createdate: (o.created ?? ago(20)).toISOString(),
      hs_lastmodifieddate: ago(0).toISOString(),
      hubspot_owner_id: o.owner,
      ...(o.addedBy ? { added_by: o.addedBy } : {}),
      ...(o.file ? { hs_object_source_label: 'IMPORT', hs_object_source_detail_1: o.file } : {}),
      hs_email_optout: o.optout,
    },
  });
  return id;
};
const addDeal = (o: { name?: string; owner?: string; stage?: string; amount?: string; currency?: string; closed?: boolean; won?: boolean; closeDate?: Date; id?: string }): string => {
  const id = o.id ?? String(++seq);
  hubspot.deals.push({
    id,
    properties: {
      dealname: o.name ?? `Deal ${id}`,
      pipeline: 'default',
      dealstage: o.stage ?? 'appointmentscheduled',
      amount: o.amount,
      deal_currency_code: o.currency,
      closedate: o.closeDate?.toISOString(),
      hs_is_closed: String(o.closed ?? false),
      hs_is_closed_won: String(o.won ?? false),
      hubspot_owner_id: o.owner ?? '101',
      hs_lastmodifieddate: ago(0).toISOString(),
    },
  });
  return id;
};
const sinceMark = () => hubspot.requests.length;
const paths = (from: number) => hubspot.requests.slice(from).map((r) => `${r.method} ${r.url.pathname}`);

beforeAll(async () => {
  t = await createTestApp({ overrides: [{ provide: TOOL_FETCH, useValue: fetchAny }, { provide: HUBSPOT_WAIT, useValue: hubspot.wait }] });
  // The calls below happen a few minutes ago: in the first hour of a company day (it starts at 2:00 AM) move the test clock on.
  const startOfDay = companyDayRange(companyDay(t.clock.now())).start.getTime();
  const elapsed = t.clock.now().getTime() - startOfDay;
  if (elapsed < 90 * MIN) t.clock.advance(90 * MIN - elapsed);
  await t.signInAll();
  prisma = createTestPrisma();
  today = companyDay(t.clock.now());
  for (const e of await prisma.employee.findMany({ select: { id: true, empId: true } })) ids[e.empId] = e.id;
  await newLead(HIRA, 'a', 'Ayesha Khan', 'ayesha@a-hsd.test');
  await newLead(HIRA, 'b', 'Omar Farooq', 'omar@b-hsd.test');
  await newLead(KAMRAN, 'k', 'Lena Park', 'lena@k-hsd.test');
  dealA = await newDeal(HIRA, lead.a); // stays "new" until something moves it
  dealB = await newDeal(HIRA, lead.b);
  await as(HIRA).post(`${API}/sales/deals/${dealB}/move`).send({ toStage: 'contacted', version: await version(dealB) }).expect(200);
  await as(HIRA).post(`${API}/sales/deals/${dealB}/move`).send({ toStage: 'replied', version: await version(dealB) }).expect(200);
}, 180000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

describe('set up: Apollo and HubSpot connected, their users linked', () => {
  it('saves both keys, tests them, links the users and turns both on', async () => {
    await t.stepUp(CTO);
    await as(CTO).post(`${API}/integrations/apollo/key`).send({ apiKey: tools.apollo.key }).expect(200);
    tools.apollo.users = [
      { id: 'u-hira', name: 'Hira (Apollo)', email: 'hira@aceva.test' },
      { id: 'u-kam', name: 'Kamran (Apollo)', email: 'kamran@aceva.test' },
    ];
    expect((await as(CTO).post(`${API}/integrations/apollo/test`).expect(200)).body).toMatchObject({ ok: true });
    await as(CTO).put(`${API}/integrations/apollo/users/u-hira`).send({ empId: HIRA }).expect(200);
    await as(CTO).put(`${API}/integrations/apollo/users/u-kam`).send({ empId: KAMRAN }).expect(200);
    await as(CTO).patch(`${API}/integrations/apollo`).send({ status: 'on', syncEveryMin: 15 }).expect(200);

    await t.stepUp(CTO);
    await as(CTO).post(`${API}/integrations/hubspot/key`).send({ apiKey: hubspot.key }).expect(200);
    expect((await as(CTO).post(`${API}/integrations/hubspot/test`).expect(200)).body).toMatchObject({ ok: true, error: null });
    await as(CTO).put(`${API}/integrations/hubspot/users/101`).send({ empId: HIRA }).expect(200);
    await as(CTO).put(`${API}/integrations/hubspot/users/102`).send({ empId: KAMRAN }).expect(200);
    await as(CTO).patch(`${API}/integrations/hubspot`).send({ status: 'on', syncEveryMin: 15 }).expect(200);
    const row = await prisma.integrationConnection.findUniqueOrThrow({ where: { tool: 'hubspot' } });
    expect(row.enabled).toBe(true);
    expect(row.syncFrom!.toISOString().slice(0, 10)).toBe(today);
  });

  it('a first sync with nothing in HubSpot works and stores nothing', async () => {
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 0, duplicates: 0, unmatched: 0, error: null });
    expect(await prisma.integrationItem.count({ where: { tool: 'hubspot' } })).toBe(0);
  });
});

// ======================================================================================================= AC3.6, calls

describe('HubSpot calls (AC3.6) an outbound call counts once', () => {
  it('a COMPLETED outbound call with a contact is one item, counted once on the dashboard and in synced activity, and not again by a second sync', async () => {
    const before = { calls: await callsOf(HIRA), week: (await progress(HIRA)).week.calls };
    const mark = sinceMark();
    const id = addCall({ at: ago(50), email: 'solo@x-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1, duplicates: 0, unmatched: 0, error: null });

    const row = await item('hubspot', `call:${id}`);
    expect(row).toMatchObject({ kind: 'call', employeeId: ids[HIRA], externalUserId: '101', contactEmail: 'solo@x-hsd.test', duplicateOfId: null, excludedAt: null });
    expect(await callsOf(HIRA)).toBe(before.calls + 1);
    expect((await progress(HIRA)).week.calls).toBe(before.week + 1);
    const mine = await activity(HIRA);
    expect(mine.counts.call).toBe(before.calls + 1);
    expect(mine.items.filter((i: { tool: string; kind: string }) => i.tool === 'hubspot' && i.kind === 'call')).toHaveLength(before.calls + 1);

    // the contact's email came from the v4 associations and a batch read of the contacts, nothing else
    const sent = paths(mark);
    expect(sent).toContain('POST /crm/v3/objects/calls/search');
    expect(sent).toContain('POST /crm/v4/associations/calls/contacts/batch/read');
    expect(sent).toContain('POST /crm/v3/objects/contacts/batch/read');
    const batch = hubspot.requests.slice(mark).find((r) => r.url.pathname === '/crm/v3/objects/contacts/batch/read')!;
    expect(batch.body).toMatchObject({ properties: ['email'], inputs: [{ id: contactFor('solo@x-hsd.test') }] });

    // the same answers again: nothing new, nothing counted twice
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 0 });
    expect(await callsOf(HIRA)).toBe(before.calls + 1);
    expect(await prisma.integrationItem.count({ where: { tool: 'hubspot', externalId: `call:${id}` } })).toBe(1);
  });

  it('calls are searched by their last change, and only the properties needed are asked for (no notes, no title)', async () => {
    // ("Test connection" asks for one record with hs_object_id only; a sync asks for pages of 200)
    const searches = hubspot.requests.filter((r) => r.url.pathname === '/crm/v3/objects/calls/search' && (r.body as { limit: number }).limit > 1);
    expect(searches.length).toBeGreaterThan(0);
    const allowed = ['hs_timestamp', 'hs_createdate', 'hs_lastmodifieddate', 'hubspot_owner_id', 'hs_call_direction', 'hs_call_status'];
    for (const s of searches) {
      const body = s.body as { properties: string[]; filterGroups: Array<{ filters: Filter[] }>; sorts: unknown[] };
      for (const p of body.properties) expect(allowed, p).toContain(p);
      expect(body.filterGroups[0].filters[0]).toMatchObject({ propertyName: 'hs_lastmodifieddate', operator: 'GTE' });
    }
  });

  it('BUSY, NO_ANSWER and FAILED outbound calls count too (an attempt is a call made)', async () => {
    const before = await callsOf(HIRA);
    const made = ['BUSY', 'NO_ANSWER', 'FAILED'].map((status, i) => addCall({ at: ago(48 - i), status, email: `attempt${i}@x-hsd.test` }));
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 3 });
    expect(await callsOf(HIRA)).toBe(before + 3);
    for (const id of made) expect(await item('hubspot', `call:${id}`)).toMatchObject({ kind: 'call', employeeId: ids[HIRA] });
  });

  it('CANCELED, QUEUED, IN_PROGRESS and inbound calls give no item and no count', async () => {
    const before = await callsOf(HIRA);
    const stored = await prisma.integrationItem.count({ where: { tool: 'hubspot' } });
    const skipped = [
      addCall({ at: ago(45), status: 'CANCELED', email: 'c1@x-hsd.test' }),
      addCall({ at: ago(44), status: 'IN_PROGRESS', email: 'c2@x-hsd.test' }),
      addCall({ at: ago(43), status: 'QUEUED', email: 'c3@x-hsd.test' }),
      addCall({ at: ago(42), direction: 'INBOUND', status: 'COMPLETED', email: 'c4@x-hsd.test' }),
    ];
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 0 });
    expect(await callsOf(HIRA)).toBe(before);
    expect(await prisma.integrationItem.count({ where: { tool: 'hubspot' } })).toBe(stored);
    expect(await prisma.integrationItem.count({ where: { tool: 'hubspot', externalId: { in: skipped.map((id) => `call:${id}`) } } })).toBe(0);
  });

  it('a call that was still running is picked up by a later sync once it has finished, and counts once', async () => {
    const before = await callsOf(HIRA);
    const running = hubspot.calls.find((c) => c.properties.hs_call_status === 'IN_PROGRESS')!;
    running.properties.hs_call_status = 'COMPLETED';
    running.properties.hs_lastmodifieddate = ago(0).toISOString();
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1 });
    expect(await callsOf(HIRA)).toBe(before + 1);
    expect(await syncHubspot()).toMatchObject({ items: 0 });
    expect(await callsOf(HIRA)).toBe(before + 1);
  });

  it('a call with no associated contact waits 2 hours for HubSpot to attach one; after that it counts once, with no email to match or dedupe', async () => {
    const before = await callsOf(HIRA);
    const id = addCall({ at: ago(41), email: null });
    // less than 2 hours old and no contact yet: not stored, not counted
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 0 });
    expect(await item('hubspot', `call:${id}`)).toBeNull();
    expect(await callsOf(HIRA)).toBe(before);
    // still no contact 2 hours after the call: it is taken without an email, and counts
    expect(await syncHubspotLater()).toMatchObject({ result: 'ok', items: 1 });
    expect(await item('hubspot', `call:${id}`)).toMatchObject({ contactEmail: null, employeeId: ids[HIRA], duplicateOfId: null });
    expect(await callsOf(HIRA)).toBe(before + 1);
    // once
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 0 });
    expect(await callsOf(HIRA)).toBe(before + 1);
  });

  it('a call of another owner counts for that owner only', async () => {
    const hira = await callsOf(HIRA);
    const kamran = await callsOf(KAMRAN);
    addCall({ at: ago(40), owner: '102', email: 'for-kamran@x-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1 });
    expect(await callsOf(HIRA)).toBe(hira);
    expect(await callsOf(KAMRAN)).toBe(kamran + 1);
  });

  it('an Apollo dialer call to the same email 1 minute AFTER the HubSpot call is a duplicate: it counts once', async () => {
    const before = await callsOf(HIRA);
    const weekBefore = (await progress(HIRA)).week.calls;
    const at = ago(38);
    const hs = addCall({ at, email: 'dup-order-1@x-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ items: 1, duplicates: 0 });
    tools.apollo.calls.push({ id: 'ap-1', user_id: 'u-hira', start_time: new Date(at.getTime() + MIN).toISOString(), contact: { email: 'dup-order-1@x-hsd.test' } });
    expect(await syncApollo()).toMatchObject({ result: 'ok', items: 1, duplicates: 1 });
    const first = await item('hubspot', `call:${hs}`);
    expect(first!.duplicateOfId).toBeNull();
    // a duplicate is kept as a record of the same call, and given to nobody: the first record is the one that counts
    expect(await item('apollo', 'call:ap-1')).toMatchObject({ duplicateOfId: first!.id, kind: 'call', excludedAt: null });
    expect(await callsOf(HIRA)).toBe(before + 1);
    expect((await activity(HIRA)).counts.call).toBe(await callsOf(HIRA));
    expect((await progress(HIRA)).week.calls).toBe(weekBefore + 1);
  });

  it('and the other way round: the Apollo call first, the HubSpot copy 1 minute later is the duplicate', async () => {
    const before = await callsOf(HIRA);
    const at = ago(36);
    tools.apollo.calls.push({ id: 'ap-2', user_id: 'u-hira', start_time: at.toISOString(), contact: { email: 'dup-order-2@x-hsd.test' } });
    expect(await syncApollo()).toMatchObject({ items: 1, duplicates: 0 });
    const hs = addCall({ at: new Date(at.getTime() + MIN), email: 'dup-order-2@x-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1, duplicates: 1 });
    const apollo = await item('apollo', 'call:ap-2');
    expect(apollo!.duplicateOfId).toBeNull();
    const hubspotRow = await item('hubspot', `call:${hs}`);
    expect(hubspotRow).toMatchObject({ duplicateOfId: apollo!.id, kind: 'call' });
    expect(await callsOf(HIRA)).toBe(before + 1);
    // the duplicate is not listed in synced activity either
    const mine = await activity(HIRA);
    expect(mine.items.filter((i: { id: string }) => i.id === apollo!.id)).toHaveLength(1);
    expect(mine.items.some((i: { id: string }) => i.id === hubspotRow!.id)).toBe(false);
  });

  it('a call more than 2 minutes apart, or to another email, is a different call: both count', async () => {
    const before = await callsOf(HIRA);
    const at = ago(34);
    tools.apollo.calls.push({ id: 'ap-3', user_id: 'u-hira', start_time: at.toISOString(), contact: { email: 'far@x-hsd.test' } });
    tools.apollo.calls.push({ id: 'ap-4', user_id: 'u-hira', start_time: at.toISOString(), contact: { email: 'near-a@x-hsd.test' } });
    expect(await syncApollo()).toMatchObject({ items: 2, duplicates: 0 });
    addCall({ at: new Date(at.getTime() + 3 * MIN), email: 'far@x-hsd.test' }); // 3 minutes later
    addCall({ at: new Date(at.getTime() + MIN), email: 'near-b@x-hsd.test' }); // 1 minute later, another person
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 2, duplicates: 0 });
    expect(await callsOf(HIRA)).toBe(before + 4);
  });

  it('a call without a contact email is never matched to an Apollo call', async () => {
    const before = await callsOf(HIRA);
    const at = ago(32);
    tools.apollo.calls.push({ id: 'ap-5', user_id: 'u-hira', start_time: at.toISOString(), contact: { email: 'who@x-hsd.test' } });
    expect(await syncApollo()).toMatchObject({ items: 1 });
    const id = addCall({ at, email: null });
    // fresh and without a contact: it waits (only the Apollo call counts so far)
    expect(await syncHubspot()).toMatchObject({ items: 0, duplicates: 0 });
    expect(await item('hubspot', `call:${id}`)).toBeNull();
    expect(await callsOf(HIRA)).toBe(before + 1);
    // 2 hours on, still without a contact: it is its own call, never a duplicate of the Apollo one
    expect(await syncHubspotLater()).toMatchObject({ result: 'ok', items: 1, duplicates: 0 });
    expect(await item('hubspot', `call:${id}`)).toMatchObject({ contactEmail: null, duplicateOfId: null, employeeId: ids[HIRA] });
    expect(await callsOf(HIRA)).toBe(before + 2);
  });

  it('a fresh call with no contact waits, and counts once when a later sync finds the contact HubSpot attached', async () => {
    const before = await callsOf(HIRA);
    const id = addCall({ at: ago(31), email: null });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 0 });
    expect(await item('hubspot', `call:${id}`)).toBeNull();
    expect(await callsOf(HIRA)).toBe(before);
    // HubSpot attaches the contact (which changes the call)
    hubspot.assoc.calls.set(id, [contactFor('attached-later@x-hsd.test')]);
    hubspot.calls.find((c) => c.id === id)!.properties.hs_lastmodifieddate = ago(0).toISOString();
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1, duplicates: 0 });
    expect(await item('hubspot', `call:${id}`)).toMatchObject({ contactEmail: 'attached-later@x-hsd.test', employeeId: ids[HIRA], duplicateOfId: null });
    expect(await callsOf(HIRA)).toBe(before + 1);
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 0 });
    expect(await callsOf(HIRA)).toBe(before + 1);
  });

  it('and so the waiting HubSpot copy of an Apollo call is matched to it once the contact is attached: one call, counted once', async () => {
    const before = await callsOf(HIRA);
    const at = ago(31);
    tools.apollo.calls.push({ id: 'ap-wait', user_id: 'u-hira', start_time: at.toISOString(), contact: { email: 'matched-later@x-hsd.test' } });
    expect(await syncApollo()).toMatchObject({ items: 1, duplicates: 0 });
    const id = addCall({ at: new Date(at.getTime() + 30_000), email: null });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 0 });
    expect(await callsOf(HIRA)).toBe(before + 1);
    hubspot.assoc.calls.set(id, [contactFor('matched-later@x-hsd.test')]);
    hubspot.calls.find((c) => c.id === id)!.properties.hs_lastmodifieddate = ago(0).toISOString();
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1, duplicates: 1 });
    const apollo = await item('apollo', 'call:ap-wait');
    expect(apollo).toMatchObject({ duplicateOfId: null, employeeId: ids[HIRA] });
    expect(await item('hubspot', `call:${id}`)).toMatchObject({ contactEmail: 'matched-later@x-hsd.test', duplicateOfId: apollo!.id });
    expect(await callsOf(HIRA)).toBe(before + 1);
  });

  it('the same holds for another person: Kamran\'s Apollo call and the HubSpot copy 30 seconds later count once for him', async () => {
    const before = await callsOf(KAMRAN);
    const at = ago(30);
    tools.apollo.calls.push({ id: 'ap-6', user_id: 'u-kam', start_time: at.toISOString(), contact: { email: 'shared@x-hsd.test' } });
    expect(await syncApollo()).toMatchObject({ items: 1 });
    addCall({ at: new Date(at.getTime() + 30_000), owner: '102', email: 'shared@x-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1, duplicates: 1 });
    expect(await callsOf(KAMRAN)).toBe(before + 1);
  });
});

// ======================================================================================================= AC3.7, calls

describe('HubSpot calls (AC3.7) a call matched to the person\'s lead', () => {
  it('goes on the lead\'s timeline as "Call made (HubSpot)" with source hubspot, and moves a new deal forward to Contacted', async () => {
    expect(await stageOf(dealA)).toBe('new');
    expect((await timeline(HIRA, lead.a)).filter((a) => a.source === 'hubspot')).toEqual([]);
    const id = addCall({ at: ago(28), email: 'ayesha@a-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1 });
    const row = await item('hubspot', `call:${id}`);
    expect(row).toMatchObject({ leadId: lead.a, employeeId: ids[HIRA] });
    expect(row!.activityId).not.toBeNull();
    expect((await timeline(HIRA, lead.a)).filter((a) => a.source === 'hubspot')).toMatchObject([{ kind: 'call', source: 'hubspot', summary: 'Call made (HubSpot)', actor: { empId: HIRA } }]);
    expect(await stageOf(dealA)).toBe('contacted');
    // and activity tracking (Module 4) has it, marked with the tool
    await t.app.get(ActivityRecorder).flush();
    const tracked = await prisma.activityEvent.findMany({ where: { employeeId: ids[HIRA], source: 'hubspot', action: 'call' } });
    expect(tracked.length).toBeGreaterThanOrEqual(1);
    expect(tracked.some((e) => e.description === 'Made a call (HubSpot)')).toBe(true);
  });

  it('never moves a deal backwards: a deal already at Replied stays there, but the call is on the timeline', async () => {
    expect(await stageOf(dealB)).toBe('replied');
    addCall({ at: ago(27), email: 'omar@b-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ items: 1 });
    expect((await timeline(HIRA, lead.b)).filter((a) => a.source === 'hubspot')).toMatchObject([{ kind: 'call', source: 'hubspot', summary: 'Call made (HubSpot)' }]);
    expect(await stageOf(dealB)).toBe('replied');
  });

  it('a lead owned by someone outside the person\'s team gets no timeline entry and no deal move, but the call still counts for the person', async () => {
    const before = await callsOf(HIRA);
    const id = addCall({ at: ago(26), email: 'lena@k-hsd.test' }); // Kamran's lead, called by Hira's HubSpot seat
    expect(await syncHubspot()).toMatchObject({ items: 1 });
    expect(await item('hubspot', `call:${id}`)).toMatchObject({ leadId: null, activityId: null, employeeId: ids[HIRA] });
    expect((await timeline(KAMRAN, lead.k)).filter((a) => a.source === 'hubspot')).toEqual([]);
    expect(await callsOf(HIRA)).toBe(before + 1);
  });

  it('a second call to the same lead adds a second timeline entry, and a lead that nobody has just counts', async () => {
    addCall({ at: ago(25), email: 'ayesha@a-hsd.test' });
    addCall({ at: ago(24), email: 'nobody-knows@x-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ items: 2 });
    expect((await timeline(HIRA, lead.a)).filter((a) => a.source === 'hubspot')).toHaveLength(2);
    expect(await prisma.salesLead.count({ where: { emailNormalized: 'nobody-knows@x-hsd.test' } })).toBe(0);
  });
});

// ======================================================================================================= AC3.8, calls

describe('HubSpot calls (AC3.8) logged long after they happened', () => {
  it('a call created in HubSpot 3 days after its time is stored, left out of the counts, and touches no lead', async () => {
    const before = { calls: await callsOf(HIRA), week: (await progress(HIRA)).week.calls, stage: await stageOf(dealB), lines: (await timeline(HIRA, lead.b)).length };
    const at = ago(22);
    const id = addCall({ at, created: new Date(at.getTime() + 3 * 24 * 60 * MIN), email: 'omar@b-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1 });
    const row = await item('hubspot', `call:${id}`);
    expect(row!.excludedAt).not.toBeNull();
    expect(row).toMatchObject({ employeeId: ids[HIRA], leadId: null, activityId: null, duplicateOfId: null });
    expect(await callsOf(HIRA)).toBe(before.calls);
    expect((await progress(HIRA)).week.calls).toBe(before.week);
    const mine = await activity(HIRA);
    expect(mine.counts.call).toBe(before.calls);
    expect(mine.items.find((i: { id: string }) => i.id === row!.id)).toMatchObject({ kind: 'call', excluded: true });
    expect((await timeline(HIRA, lead.b)).length).toBe(before.lines);
    expect(await stageOf(dealB)).toBe(before.stage);
  });

  it('48 hours is the limit: a call created exactly 48 hours later counts', async () => {
    const before = await callsOf(HIRA);
    const at = ago(21);
    addCall({ at, created: new Date(at.getTime() + 48 * 60 * MIN), email: 'limit@x-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ items: 1 });
    expect(await callsOf(HIRA)).toBe(before + 1);
  });

  it('a call left out (logged late) never hides the real Apollo call: the Apollo call to the same email 1 minute later counts once', async () => {
    const before = await callsOf(HIRA);
    const at = ago(20);
    const hs = addCall({ at, created: new Date(at.getTime() + 3 * 24 * 60 * MIN), email: 'late-first@x-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1 });
    expect((await item('hubspot', `call:${hs}`))!.excludedAt).not.toBeNull();
    expect(await callsOf(HIRA)).toBe(before);
    tools.apollo.calls.push({ id: 'ap-late', user_id: 'u-hira', start_time: new Date(at.getTime() + MIN).toISOString(), contact: { email: 'late-first@x-hsd.test' } });
    expect(await syncApollo()).toMatchObject({ result: 'ok', items: 1, duplicates: 0 });
    expect(await item('apollo', 'call:ap-late')).toMatchObject({ duplicateOfId: null, employeeId: ids[HIRA], excludedAt: null });
    expect(await item('hubspot', `call:${hs}`)).toMatchObject({ duplicateOfId: null });
    expect(await callsOf(HIRA)).toBe(before + 1);
    expect(await syncApollo()).toMatchObject({ result: 'ok', items: 0 });
    expect(await callsOf(HIRA)).toBe(before + 1);
  });
});

// ============================================================================================= optional reads, a 403

describe('HubSpot optional reads: a list the key cannot read is a note, not a failure', () => {
  const stored = () => prisma.integrationItem.count({ where: { tool: 'hubspot' } });
  const afterwards = async (run: { result: string; error: string | null }) => {
    expect(run.result).toBe('ok');
    const row = await prisma.integrationConnection.findUniqueOrThrow({ where: { tool: 'hubspot' } });
    expect(row).toMatchObject({ attempt: 0, failingSince: null, lastError: null });
    expect(row.lastSuccessAt).not.toBeNull();
  };

  it('calls not readable: the run is ok with a note, meetings are still read, and what was stored stays counted', async () => {
    const before = await callsOf(HIRA);
    hubspot.denied.set('calls', 'crm.objects.calls.read');
    addCall({ at: ago(19), email: 'denied-call@x-hsd.test' });
    const meeting = addMeeting({ at: ago(18), start: ago(18).toISOString(), owner: '102', email: null });
    const run = await syncHubspot();
    hubspot.denied.clear();
    await afterwards(run);
    expect(run).toMatchObject({ items: 1, error: 'Calls could not be read with this key' });
    expect(await item('hubspot', `meeting:${meeting}`)).not.toBeNull();
    expect(await callsOf(HIRA)).toBe(before);
    // the key is allowed again: the call that was missed is read now
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1, error: null });
    expect(await callsOf(HIRA)).toBe(before + 1);
  });

  it('meetings not readable: the same, with its own note, and calls are still read', async () => {
    hubspot.denied.set('meetings', 'crm.objects.meetings.read');
    addMeeting({ at: ago(17), start: ago(17).toISOString(), owner: '102' });
    const call = addCall({ at: ago(16), email: 'denied-meeting@x-hsd.test' });
    const run = await syncHubspot();
    hubspot.denied.clear();
    await afterwards(run);
    expect(run).toMatchObject({ items: 1, error: 'Meetings could not be read with this key' });
    expect(await item('hubspot', `call:${call}`)).not.toBeNull();
    expect(await syncHubspot()).toMatchObject({ items: 1, error: null }); // the meeting, now readable
  });

  it('contacts not readable: the run is ok with a note and no lead is made', async () => {
    hubspot.denied.set('contacts', 'crm.objects.contacts.read');
    addContact({ email: 'denied-contact@x-hsd.test', owner: '101' });
    const run = await syncHubspot();
    await afterwards(run);
    expect(run.error).toBe('New contacts could not be read with this key');
    expect(await leadsByEmail('denied-contact@x-hsd.test')).toHaveLength(0);
    hubspot.denied.clear();
    expect(await syncHubspot()).toMatchObject({ result: 'ok', error: null });
    expect(await leadsByEmail('denied-contact@x-hsd.test')).toHaveLength(1); // read at the next sync
  });

  it('deals not readable: the run is ok with a note', async () => {
    hubspot.denied.set('deals', 'crm.objects.deals.read');
    const run = await syncHubspot();
    hubspot.denied.clear();
    await afterwards(run);
    expect(run.error).toBe('Deals could not be read with this key');
  });

  it('the contacts of calls not readable (associations, or the contact batch read): the run says so, a fresh call waits, and after 2 hours it counts without an email', async () => {
    const first = await callsOf(HIRA);
    for (const [what, minutes] of [['associations', 15], ['contacts-batch', 14]] as const) {
      const before = await callsOf(HIRA);
      const call = addCall({ at: ago(minutes), email: `${what}-denied@x-hsd.test` });
      hubspot.denied.set(what, 'crm.objects.contacts.read');
      try {
        const run = await syncHubspot();
        await afterwards(run);
        expect(run, what).toMatchObject({ items: 0, error: 'The contacts of calls and meetings could not be read with this key' });
        expect(await item('hubspot', `call:${call}`), what).toBeNull();
        expect(await callsOf(HIRA), what).toBe(before);
        // still not readable 2 hours after the call: it is taken without an email, and counts
        const later = await syncHubspotLater();
        await afterwards(later);
        expect(later, what).toMatchObject({ items: 1, error: 'The contacts of calls and meetings could not be read with this key' });
        expect(await item('hubspot', `call:${call}`), what).toMatchObject({ contactEmail: null, employeeId: ids[HIRA] });
      } finally {
        hubspot.denied.clear();
      }
      expect(await callsOf(HIRA), what).toBe(before + 1);
      // counted once when the contacts can be read again
      expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 0, error: null });
      expect(await callsOf(HIRA), what).toBe(before + 1);
    }
    expect(await callsOf(HIRA)).toBe(first + 2);
  });

  it('several refused lists give one note with all of them, and the owners are still read', async () => {
    for (const what of ['calls', 'meetings', 'contacts', 'deals']) hubspot.denied.set(what, `crm.objects.${what}.read`);
    const before = await stored();
    const run = await syncHubspot();
    hubspot.denied.clear();
    await afterwards(run);
    expect(run).toMatchObject({ items: 0 });
    for (const text of ['Calls could not be read', 'Meetings could not be read', 'New contacts could not be read', 'Deals could not be read']) expect(run.error).toContain(text);
    expect(await stored()).toBe(before);
  });

  it('a stage and pipeline name that cannot be read are left empty; the deal is still kept', async () => {
    hubspot.denied.set('pipelines', 'crm.objects.deals.read');
    const id = addDeal({ name: 'No labels', amount: '10', currency: 'PKR' });
    const run = await syncHubspot();
    hubspot.denied.clear();
    await afterwards(run);
    expect(await prisma.integrationHubspotDeal.findUniqueOrThrow({ where: { hubspotDealId: id } })).toMatchObject({ stageId: 'appointmentscheduled', stageLabel: null, pipelineId: 'default', pipelineLabel: null });
    // read again with the pipelines: the labels are filled in, in place
    expect(await syncHubspot()).toMatchObject({ result: 'ok', error: null });
    expect(await prisma.integrationHubspotDeal.findUniqueOrThrow({ where: { hubspotDealId: id } })).toMatchObject({ stageLabel: 'Appointment Scheduled', pipelineLabel: 'Sales Pipeline' });
    hubspot.deals = hubspot.deals.filter((d) => d.id !== id);
    await prisma.integrationHubspotDeal.deleteMany({});
  });
});

// ======================================================================================================= AC4, meetings

describe('HubSpot meetings (AC4) shown, never counted as meetings booked', () => {
  const salesActivities = () => prisma.salesActivity.count();

  it('AC4.1: a meeting is an item of kind meeting at its start time, and shows in synced activity with counts.meeting = 1', async () => {
    const start = ago(12);
    const before = { activity: await activity(HIRA), month: companyMonth(t.clock.now()) };
    const id = addMeeting({ at: ago(300), start: String(start.getTime()), email: 'ayesha@a-hsd.test' }); // the start time in milliseconds
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1, duplicates: 0, unmatched: 0 });
    const row = await item('hubspot', `meeting:${id}`);
    expect(row).toMatchObject({ kind: 'meeting', employeeId: ids[HIRA], externalUserId: '101', duplicateOfId: null, excludedAt: null, contactEmail: 'ayesha@a-hsd.test' });
    expect(row!.occurredAt.getTime()).toBe(start.getTime());
    const mine = await activity(HIRA);
    expect(mine.counts.meeting).toBe(before.activity.counts.meeting + 1);
    expect(mine.counts.meeting).toBe(1);
    expect(mine.items.find((i: { id: string }) => i.id === row!.id)).toMatchObject({ tool: 'hubspot', kind: 'meeting', excluded: false, lead: null });
    // the meeting's contact came from its own association request
    expect(hubspot.requests.some((r) => r.url.pathname === '/crm/v4/associations/meetings/contacts/batch/read')).toBe(true);
  });

  it('AC4.2: it creates no sales activity, no timeline entry, no activity-tracking entry, and meetings booked does not change', async () => {
    const before = { rows: await salesActivities(), month: await metrics().monthValues(ids[HIRA], companyMonth(t.clock.now())), progress: await progress(HIRA) };
    const hubspotActivities = await prisma.salesActivity.count({ where: { source: 'hubspot', kind: 'meeting' } });
    const id = addMeeting({ at: ago(11), start: ago(11).toISOString(), email: 'ayesha@a-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1 });
    const row = await item('hubspot', `meeting:${id}`);
    expect(row).toMatchObject({ kind: 'meeting', employeeId: ids[HIRA], leadId: null, activityId: null });

    expect(await salesActivities()).toBe(before.rows);
    expect(await prisma.salesActivity.count({ where: { source: 'hubspot', kind: 'meeting' } })).toBe(hubspotActivities);
    expect((await timeline(HIRA, lead.a)).some((a) => a.kind === 'meeting')).toBe(false);
    await t.app.get(ActivityRecorder).flush();
    expect(await prisma.activityEvent.count({ where: { employeeId: ids[HIRA], source: 'hubspot', description: { contains: 'meeting', mode: 'insensitive' } } })).toBe(0);
    expect(await metrics().monthValues(ids[HIRA], companyMonth(t.clock.now()))).toEqual(before.month);
    const after = await progress(HIRA);
    expect(after.month.meetingsBooked).toEqual(before.progress.month.meetingsBooked);
    expect(after.week.meetings).toBe(before.progress.week.meetings);
    // it is still shown in synced activity, twice now
    expect((await activity(HIRA)).counts.meeting).toBe(2);
  });

  it('a meeting without a start time uses HubSpot\'s time; a cancelled one is not kept; a meeting logged long afterwards is shown as left out', async () => {
    const at = ago(10);
    const plain = addMeeting({ at, start: undefined });
    const cancelled = addMeeting({ at: ago(9), start: ago(9).toISOString(), outcome: 'CANCELED' });
    const late = addMeeting({ at: ago(8), start: ago(8).toISOString(), created: new Date(ago(8).getTime() + 3 * 24 * 60 * MIN) });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 2 });
    expect((await item('hubspot', `meeting:${plain}`))!.occurredAt.getTime()).toBe(at.getTime());
    expect(await item('hubspot', `meeting:${cancelled}`)).toBeNull();
    expect((await item('hubspot', `meeting:${late}`))!.excludedAt).not.toBeNull();
    const mine = await activity(HIRA);
    expect(mine.counts.meeting).toBe(3); // the first two and the one without a start time; not the one logged late
  });

  it('a meeting of Kamran\'s owner is Kamran\'s, and nobody\'s meetings booked change', async () => {
    const before = await metrics().monthValues(ids[KAMRAN], companyMonth(t.clock.now()));
    const meetings = (await activity(KAMRAN)).counts.meeting;
    expect(meetings).toBe(2); // the two read in the "not readable" tests above
    addMeeting({ at: ago(7), start: ago(7).toISOString(), owner: '102', email: 'lena@k-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ items: 1 });
    expect((await activity(KAMRAN)).counts.meeting).toBe(meetings + 1);
    expect(await metrics().monthValues(ids[KAMRAN], companyMonth(t.clock.now()))).toEqual(before);
    // access: only the person and their manager see it
    await as(HIRA).get(`${API}/sales/tool-activity?empId=${KAMRAN}`).expect(403);
    expect((await as(DIRECTOR).get(`${API}/sales/tool-activity?empId=${KAMRAN}`).expect(200)).body.counts.meeting).toBe(meetings + 1);
    await t.anonymous().get(`${API}/sales/tool-activity`).expect(401);
  });
});

// ================================================================================================ AC5, contacts to leads

describe('HubSpot contacts become leads (AC5)', () => {
  it('AC5.1: a new contact of a linked owner becomes that person\'s lead with source hubspot, an audit entry, and leadsAdded +1', async () => {
    const before = (await metrics().dailyValues(ids[HIRA], today)).leadsAdded!;
    const id = addContact({ email: 'New.Person@Fresh-hsd.test', first: 'Nadia', last: 'Noor', owner: '101', company: 'Fresh HSD Ltd' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', error: null });
    const leads = await leadsByEmail('new.person@fresh-hsd.test');
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ source: 'hubspot', ownerId: ids[HIRA], createdBy: ids[HIRA], fullName: 'Nadia Noor', jobTitle: 'Founder' });
    const audit = await prisma.auditLog.findMany({ where: { action: 'integrations.lead.imported', targetId: leads[0].id } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: null, details: { source: 'hubspot', onBehalfOf: HIRA, hubspotContactId: id } });
    expect((await metrics().dailyValues(ids[HIRA], today)).leadsAdded).toBe(before + 1);
    // marked as seen, and not counted as an activity
    expect(await item('hubspot', `contact:${id}`)).toMatchObject({ kind: 'new_contact', employeeId: ids[HIRA] });
  });

  it('AC5.4: the sync run again, twice, still gives one lead and no second count', async () => {
    const before = (await metrics().dailyValues(ids[HIRA], today)).leadsAdded!;
    const items = await prisma.integrationItem.count({ where: { tool: 'hubspot', kind: 'new_contact' } });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 0 });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 0 });
    expect(await leadsByEmail('new.person@fresh-hsd.test')).toHaveLength(1);
    expect((await metrics().dailyValues(ids[HIRA], today)).leadsAdded).toBe(before);
    expect(await prisma.integrationItem.count({ where: { tool: 'hubspot', kind: 'new_contact' } })).toBe(items);
    expect(await prisma.auditLog.count({ where: { action: 'integrations.lead.imported', targetId: (await leadsByEmail('new.person@fresh-hsd.test'))[0].id } })).toBe(1);
  });

  it('AC5.2: an email that is already a lead (anyone\'s) gives no new lead and no change of owner', async () => {
    const before = await prisma.salesLead.count();
    addContact({ email: 'lena@k-hsd.test', owner: '101', first: 'Lena', last: 'Again' }); // Kamran's lead, brought in by Hira's owner
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    expect(await prisma.salesLead.count()).toBe(before);
    expect(await leadsByEmail('lena@k-hsd.test')).toMatchObject([{ id: lead.k, ownerId: ids[KAMRAN], source: 'linkedin' }]);
    // a different letter case of an existing lead's email is the same email
    addContact({ email: 'AYESHA@A-HSD.TEST', owner: '101', first: 'Ayesha', last: 'Again' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    expect(await leadsByEmail('ayesha@a-hsd.test')).toHaveLength(1);
    expect(await prisma.salesLead.count()).toBe(before);
  });

  it('AC5.2: an email on the do-not-contact list gives no lead', async () => {
    await as(DIRECTOR).post(`${API}/sales/do-not-contact`).send({ email: 'do-not@dnc-hsd.test', reason: 'Asked us not to write again' }).expect(201);
    addContact({ email: 'do-not@dnc-hsd.test', owner: '101' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    expect(await leadsByEmail('do-not@dnc-hsd.test')).toHaveLength(0);
  });

  it('AC5.2: a contact who opted out of email in HubSpot gives no lead (any form of true), one who did not does', async () => {
    addContact({ email: 'optout1@oo-hsd.test', owner: '101', optout: 'true' });
    addContact({ email: 'optout2@oo-hsd.test', owner: '101', optout: 'TRUE' });
    addContact({ email: 'optin@oo-hsd.test', owner: '101', optout: 'false' });
    addContact({ email: 'nooptout@oo-hsd.test', owner: '101', optout: undefined });
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    expect(await leadsByEmail('optout1@oo-hsd.test')).toHaveLength(0);
    expect(await leadsByEmail('optout2@oo-hsd.test')).toHaveLength(0);
    expect(await leadsByEmail('optin@oo-hsd.test')).toHaveLength(1);
    expect(await leadsByEmail('nooptout@oo-hsd.test')).toHaveLength(1);
  });

  it('AC5.2: a contact with no name or no usable email gives no lead', async () => {
    addContact({ email: 'noname@nn-hsd.test', owner: '101', first: '', last: '' });
    addContact({ email: 'not-an-email', owner: '101' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    expect(await leadsByEmail('noname@nn-hsd.test')).toHaveLength(0);
    expect(await leadsByEmail('not-an-email')).toHaveLength(0);
  });

  it('AC5.2: an owner that is not linked gives no lead and nothing is stored; once linked, the contact is looked at again and becomes the lead of that person', async () => {
    hubspot.owners = [...hubspot.owners, { id: '103', email: 'saad@acevatech.com', firstName: 'Saad', lastName: 'S', userId: 3 }];
    const stray = addContact({ email: 'stray@un-hsd.test', owner: '103' });
    const unknownOwner = addContact({ email: 'unknown-owner@un-hsd.test', owner: '999' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    expect(await leadsByEmail('stray@un-hsd.test')).toHaveLength(0);
    expect(await leadsByEmail('unknown-owner@un-hsd.test')).toHaveLength(0);
    expect(await item('hubspot', `contact:${stray}`)).toBeNull();
    expect(await item('hubspot', `contact:${unknownOwner}`)).toBeNull();

    await as(CTO).put(`${API}/integrations/hubspot/users/103`).send({ empId: SAAD }).expect(200);
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    expect(await leadsByEmail('stray@un-hsd.test')).toMatchObject([{ source: 'hubspot', ownerId: ids[SAAD], createdBy: ids[SAAD] }]);
    expect(await leadsByEmail('unknown-owner@un-hsd.test')).toHaveLength(0);
  });

  it('an imported contact goes to the person the file is named for; "added_by" still wins', async () => {
    // HIRA is ACV-0009, whom "shahzad" in a file name stands for; owner 102 is another salesperson's link.
    addContact({ email: 'by-file@if-hsd.test', owner: '102', file: 'Shahzad_leads_2027-01-01.xlsx' });
    addContact({ email: 'no-name@if-hsd.test', owner: '102', file: 'leads.xlsx' });
    addContact({ email: 'both@if-hsd.test', owner: '102', file: 'Shahzad_leads.xlsx', addedBy: KAMRAN });
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    expect(await leadsByEmail('by-file@if-hsd.test')).toMatchObject([{ ownerId: ids[HIRA] }]);
    for (const email of ['no-name@if-hsd.test', 'both@if-hsd.test']) expect(await leadsByEmail(email)).toMatchObject([{ ownerId: ids[KAMRAN] }]);
  });

  it('"added_by" names who added a contact when a login is shared; an unknown or non-sales name falls back to the owner', async () => {
    addContact({ email: 'by-id@ab-hsd.test', owner: '101', addedBy: KAMRAN });
    addContact({ email: 'by-name@ab-hsd.test', owner: '101', addedBy: (await prisma.employee.findUniqueOrThrow({ where: { id: ids[KAMRAN] } })).fullName.toUpperCase() });
    addContact({ email: 'name-and-id@ab-hsd.test', owner: '101', addedBy: `Some Other Spelling ${KAMRAN}` });
    addContact({ email: 'unknown@ab-hsd.test', owner: '101', addedBy: 'Nobody Here' });
    addContact({ email: 'not-sales@ab-hsd.test', owner: '101', addedBy: FINANCE });
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    for (const email of ['by-id@ab-hsd.test', 'by-name@ab-hsd.test', 'name-and-id@ab-hsd.test']) expect(await leadsByEmail(email)).toMatchObject([{ ownerId: ids[KAMRAN], createdBy: ids[KAMRAN] }]);
    for (const email of ['unknown@ab-hsd.test', 'not-sales@ab-hsd.test']) expect(await leadsByEmail(email)).toMatchObject([{ ownerId: ids[HIRA], createdBy: ids[HIRA] }]);
  });

  it('AC5.3: a person already imported from Apollo is not imported again from HubSpot (the first import wins)', async () => {
    tools.apollo.contacts = [{ id: 'ak-1', owner_id: 'u-kam', name: 'Both Tools', email: 'both@bt-hsd.test', title: 'Head', organization_name: 'Both Tools Ltd', created_at: ago(30).toISOString() }];
    expect(await syncApollo()).toMatchObject({ result: 'ok' });
    expect(await leadsByEmail('both@bt-hsd.test')).toMatchObject([{ source: 'apollo', ownerId: ids[KAMRAN] }]);
    const count = await prisma.salesLead.count();
    addContact({ email: 'both@bt-hsd.test', owner: '101', first: 'Both', last: 'Tools' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    expect(await leadsByEmail('both@bt-hsd.test')).toMatchObject([{ source: 'apollo', ownerId: ids[KAMRAN], createdBy: ids[KAMRAN] }]);
    expect(await prisma.salesLead.count()).toBe(count);
    expect(await prisma.auditLog.count({ where: { action: 'integrations.lead.imported', details: { path: ['source'], equals: 'hubspot' }, targetId: (await leadsByEmail('both@bt-hsd.test'))[0].id } })).toBe(0);
  });

  it('and the other way round: a lead imported from HubSpot first is not imported again by Apollo', async () => {
    addContact({ email: 'hub-first@bt-hsd.test', owner: '101', first: 'Hub', last: 'First' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    tools.apollo.contacts = [...tools.apollo.contacts, { id: 'ak-2', owner_id: 'u-kam', name: 'Hub First', email: 'hub-first@bt-hsd.test', organization_name: 'Hub First Ltd', created_at: ago(5).toISOString() }];
    expect(await syncApollo()).toMatchObject({ result: 'ok' });
    expect(await leadsByEmail('hub-first@bt-hsd.test')).toMatchObject([{ source: 'hubspot', ownerId: ids[HIRA] }]);
  });

  it('the HubSpot source is only for the sync: a person cannot create, import or edit a lead into it', async () => {
    await as(HIRA).post(`${API}/sales/leads`).send({ source: 'hubspot', fullName: 'Typed Hub', email: 'typed-hub@th-hsd.test', company: { name: 'Typed Hub Co', website: 'th-hsd.test' } }).expect(400);
    expect(await leadsByEmail('typed-hub@th-hsd.test')).toHaveLength(0);
  });
});

// ==================================================================================================== AC6, deals

describe('HubSpot deals are shown read-only (AC6)', () => {
  const ids6: Record<string, string> = {};
  let snapshotBefore = '';
  let monthBefore: unknown[] = [];

  const dealsTable = async () => JSON.stringify([await prisma.salesDeal.findMany({ orderBy: { id: 'asc' } }), await prisma.salesDealHistory.count()]);
  const stored = () => prisma.integrationHubspotDeal.findMany({ orderBy: { hubspotDealId: 'asc' } });
  const mine = async (who: string, query = '') => (await as(who).get(`${API}/sales/hubspot-deals${query}`).expect(200)).body;

  it('AC6.3 (setup): the Pipeline has deals, one of them Won and confirmed', async () => {
    await newLead(HIRA, 'w', 'Wanda Won', 'wanda@w-hsd.test');
    const won = await newDeal(HIRA, lead.w, '250000.00');
    await as(HIRA).post(`${API}/sales/deals/${won}/request-won`).send({ version: await version(won) }).expect(200);
    await as(DIRECTOR).post(`${API}/sales/deals/${won}/confirm-won`).send({ version: await version(won) }).expect(200);
    const month = await metrics().monthValues(ids[HIRA], companyMonth(t.clock.now()));
    expect(JSON.stringify(month.won)).toContain('250000.00');
    expect(await prisma.integrationHubspotDeal.count()).toBe(0);
  });

  it('AC6.1: a sync stores the linked owners\' open deals and deals closed since the connection started, with stage and pipeline labels', async () => {
    snapshotBefore = await dealsTable();
    monthBefore = [await metrics().monthValues(ids[HIRA], companyMonth(t.clock.now())), await metrics().monthValues(ids[KAMRAN], companyMonth(t.clock.now()))];
    ids6.open = addDeal({ name: 'Website rebuild', owner: '101', stage: 'appointmentscheduled', amount: '1500.5', currency: 'EUR', closeDate: new Date(t.clock.now().getTime() + 30 * 86_400_000) });
    ids6.won = addDeal({ name: 'Big contract', owner: '102', stage: 'closedwon', amount: '20000', currency: 'USD', closed: true, won: true, closeDate: ago(60) });
    ids6.old = addDeal({ name: 'Closed long ago', owner: '101', stage: 'closedwon', amount: '5', currency: 'PKR', closed: true, won: true, closeDate: new Date(t.clock.now().getTime() - 60 * 86_400_000) });
    ids6.stranger = addDeal({ name: 'Somebody else', owner: '555', amount: '7', currency: 'PKR' });
    const mark = sinceMark();
    expect(await syncHubspot()).toMatchObject({ result: 'ok', error: null });

    const rows = await stored();
    expect(rows.map((r) => r.hubspotDealId).sort()).toEqual([ids6.open, ids6.won].sort());
    const open = rows.find((r) => r.hubspotDealId === ids6.open)!;
    expect(open).toMatchObject({ name: 'Website rebuild', employeeId: ids[HIRA], ownerExternalId: '101', pipelineId: 'default', pipelineLabel: 'Sales Pipeline', stageId: 'appointmentscheduled', stageLabel: 'Appointment Scheduled', currencyCode: 'EUR', isClosed: false, isWon: false });
    expect(open.amount!.toFixed(2)).toBe('1500.50');
    const closed = rows.find((r) => r.hubspotDealId === ids6.won)!;
    expect(closed).toMatchObject({ employeeId: ids[KAMRAN], stageLabel: 'Closed Won', currencyCode: 'USD', isClosed: true, isWon: true });
    expect(closed.amount!.toFixed(2)).toBe('20000.00');

    // what was asked: open deals of the linked owners, and closed ones since the connection started
    const searches = hubspot.requests.slice(mark).filter((r) => r.url.pathname === '/crm/v3/objects/deals/search').map((r) => r.body as { filterGroups: Array<{ filters: Filter[] }>; properties: string[] });
    expect(searches).toHaveLength(2);
    const [openSearch, closedSearch] = searches;
    const f = (s: typeof openSearch, name: string) => s.filterGroups[0].filters.find((x) => x.propertyName === name)!;
    expect(f(openSearch, 'hs_is_closed')).toMatchObject({ operator: 'EQ', value: 'false' });
    expect(f(closedSearch, 'hs_is_closed')).toMatchObject({ operator: 'EQ', value: 'true' });
    for (const s of searches) {
      expect(f(s, 'hubspot_owner_id').operator).toBe('IN');
      expect([...f(s, 'hubspot_owner_id').values!].sort()).toEqual(['101', '102', '103']);
    }
    expect(f(closedSearch, 'closedate')).toMatchObject({ operator: 'GTE', value: String(companyDayRange(today).start.getTime()) });
    expect(paths(mark)).toContain('GET /crm/v3/pipelines/deals');
  });

  it('AC6.3: the Pipeline is untouched: every sales_deals row, its stage, version and updated_at, and the Won value', async () => {
    expect(await dealsTable()).toBe(snapshotBefore);
    const parsed = JSON.parse(snapshotBefore)[0] as Array<{ stage: string; version: number; updatedAt: string }>;
    expect(parsed.length).toBeGreaterThanOrEqual(3);
    // the HubSpot "closed won" deal of Kamran (USD 20,000) is nowhere in his Won value, and Hira's Won value is only her own Pipeline's
    expect([await metrics().monthValues(ids[HIRA], companyMonth(t.clock.now())), await metrics().monthValues(ids[KAMRAN], companyMonth(t.clock.now()))]).toEqual(monthBefore);
    const kamran = await metrics().monthValues(ids[KAMRAN], companyMonth(t.clock.now()));
    expect(JSON.stringify(kamran.won)).not.toContain('20000');
    expect(kamran.won).toEqual([]);
    const hira = await metrics().monthValues(ids[HIRA], companyMonth(t.clock.now()));
    expect(JSON.stringify(hira.won)).toContain('250000.00');
    expect(JSON.stringify(hira.won)).not.toContain('EUR');
    const dash = (await as(DIRECTOR).get(`${API}/sales/dashboard`).expect(200)).body;
    expect(JSON.stringify(dash.won)).not.toContain('20000.00');
    expect(JSON.stringify(dash.won)).not.toContain('USD');
  });

  it('AC6.1: a later sync updates a deal\'s stage and amount in place (the same row), and a deal that closes is updated, not copied', async () => {
    const [before] = (await stored()).filter((r) => r.hubspotDealId === ids6.open);
    const count = (await stored()).length;
    const open = hubspot.deals.find((d) => d.id === ids6.open)!;
    open.properties.dealstage = 'contractsent';
    open.properties.amount = '1800';
    open.properties.hs_lastmodifieddate = ago(0).toISOString();
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    const after = (await stored()).find((r) => r.hubspotDealId === ids6.open)!;
    expect(after.id).toBe(before.id);
    expect(after).toMatchObject({ stageId: 'contractsent', stageLabel: 'Contract Sent' });
    expect(after.amount!.toFixed(2)).toBe('1800.00');
    expect(after.firstSeenAt).toEqual(before.firstSeenAt);
    expect((await stored()).length).toBe(count);

    // it is then closed and won in HubSpot: the same row says so
    open.properties.dealstage = 'closedwon';
    open.properties.hs_is_closed = 'true';
    open.properties.hs_is_closed_won = 'true';
    open.properties.closedate = ago(1).toISOString();
    open.properties.hs_lastmodifieddate = ago(0).toISOString();
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    const closed = (await stored()).find((r) => r.hubspotDealId === ids6.open)!;
    expect(closed).toMatchObject({ id: before.id, isClosed: true, isWon: true, stageLabel: 'Closed Won' });
    expect((await stored()).length).toBe(count);
    expect(await dealsTable()).toBe(snapshotBefore);
  });

  it('AC6.4: a currency other than PKR or USD is shown as given, with its amount, and nothing is converted', async () => {
    ids6.gbp = addDeal({ name: 'Pounds deal', owner: '101', amount: '999.999', currency: 'gbp' });
    ids6.none = addDeal({ name: 'No currency, bad amount', owner: '101', amount: 'lots', currency: undefined });
    expect(await syncHubspot()).toMatchObject({ result: 'ok' });
    const view = await mine(HIRA);
    const byName = Object.fromEntries(view.deals.map((d: { name: string }) => [d.name, d]));
    expect(byName['Pounds deal']).toMatchObject({ amount: '1000.00', currencyCode: 'GBP', closed: false, won: false });
    expect(byName['No currency, bad amount']).toMatchObject({ amount: null, currencyCode: null });
    expect(JSON.stringify(view)).not.toMatch(/valueUsd|exchange|rate/i);
    expect(await dealsTable()).toBe(snapshotBefore);
  });

  it('AC6.2: GET /sales/hubspot-deals gives the caller\'s own deals, with labels, open ones first', async () => {
    const view = await mine(HIRA);
    expect(view.person).toMatchObject({ empId: HIRA });
    expect(view.lastSuccessAt).not.toBeNull();
    const names = view.deals.map((d: { name: string }) => d.name);
    expect(names).toEqual(expect.arrayContaining(['Website rebuild', 'Pounds deal']));
    expect(names).not.toContain('Big contract'); // Kamran's
    expect(names).not.toContain('Somebody else'); // an owner nobody is linked to
    const closedAt = view.deals.findIndex((d: { closed: boolean }) => d.closed);
    const lastOpen = view.deals.map((d: { closed: boolean }) => d.closed).lastIndexOf(false);
    expect(closedAt).toBeGreaterThan(lastOpen);
    const rebuilt = view.deals.find((d: { name: string }) => d.name === 'Website rebuild');
    expect(rebuilt).toEqual({
      id: expect.any(String),
      name: 'Website rebuild',
      pipeline: 'Sales Pipeline',
      stage: 'Closed Won',
      amount: '1800.00',
      currencyCode: 'EUR',
      closeDate: expect.any(String),
      closed: true,
      won: true,
      updatedAt: expect.any(String),
    });
    expect((await mine(HIRA, `?empId=${HIRA}`)).deals).toHaveLength(view.deals.length);
  });

  it('AC6.2: the sales manager sees a team member\'s deals; the CEO / Owner sees them too', async () => {
    const kamran = await mine(DIRECTOR, `?empId=${KAMRAN}`);
    expect(kamran.person).toMatchObject({ empId: KAMRAN });
    expect(kamran.deals.map((d: { name: string }) => d.name)).toEqual(['Big contract']);
    expect(kamran.deals[0]).toMatchObject({ amount: '20000.00', currencyCode: 'USD', closed: true, won: true, stage: 'Closed Won' });
    expect((await mine(DIRECTOR, `?empId=${HIRA}`)).deals.length).toBeGreaterThan(0);
    expect((await mine(OWNER, `?empId=${KAMRAN}`)).deals).toHaveLength(1);
    // the manager's own list is their own (they have none)
    expect((await mine(DIRECTOR)).deals).toEqual([]);
  });

  it('AC6.2: a salesperson asking for someone else gets 403, and so do people who are not in Sales or not logged in', async () => {
    expect((await as(HIRA).get(`${API}/sales/hubspot-deals?empId=${KAMRAN}`).expect(403)).body.code).toBe('not_allowed');
    await as(KAMRAN).get(`${API}/sales/hubspot-deals?empId=${HIRA}`).expect(403);
    await as(HIRA).get(`${API}/sales/hubspot-deals?empId=ACV-9999`).expect(403);
    await as(FINANCE).get(`${API}/sales/hubspot-deals`).expect(403);
    await t.anonymous().get(`${API}/sales/hubspot-deals`).expect(401);
    await as(HIRA).get(`${API}/sales/hubspot-deals?empId=not-an-emp-id`).expect(400);
    // Kamran sees his own
    expect((await mine(KAMRAN)).deals.map((d: { name: string }) => d.name)).toEqual(['Big contract']);
  });

  it('a person with no HubSpot deals gets an empty list, and the answer has no secret in it', async () => {
    const view = await mine(DIRECTOR);
    expect(view.deals).toEqual([]);
    expect(JSON.stringify(await mine(HIRA))).not.toContain(hubspot.key);
  });

  it('a deal deleted in HubSpot, or given to an owner nobody is linked to, is gone from the list at the next sync', async () => {
    const names = (view: { deals: Array<{ name: string }> }) => view.deals.map((d) => d.name);
    expect(names(await mine(HIRA))).toEqual(expect.arrayContaining(['Website rebuild', 'Pounds deal', 'No currency, bad amount']));
    hubspot.deals = hubspot.deals.filter((d) => d.id !== ids6.gbp); // deleted in HubSpot
    const moved = hubspot.deals.find((d) => d.id === ids6.none)!;
    moved.properties.hubspot_owner_id = '555'; // an owner nobody is linked to
    moved.properties.hs_lastmodifieddate = ago(0).toISOString();
    expect(await syncHubspot()).toMatchObject({ result: 'ok', error: null });
    const view = await mine(HIRA);
    expect(names(view)).toContain('Website rebuild');
    expect(names(view)).not.toContain('Pounds deal');
    expect(names(view)).not.toContain('No currency, bad amount');
    expect(view.truncated).toBe(false);
    const left = (await stored()).map((r) => r.hubspotDealId);
    expect(left).not.toContain(ids6.gbp);
    expect(left).not.toContain(ids6.none);
    expect(names(await mine(KAMRAN))).toEqual(['Big contract']); // untouched
    expect(await dealsTable()).toBe(snapshotBefore);
  });

  it('deals the key may no longer read (a 403 on the deals search) are dropped from the list, and come back when it may again', async () => {
    expect((await stored()).length).toBeGreaterThan(0);
    hubspot.denied.set('deals', 'crm.objects.deals.read');
    let run: { result: string; error: string | null };
    try {
      run = await syncHubspot();
    } finally {
      hubspot.denied.clear();
    }
    expect(run).toMatchObject({ result: 'ok', error: 'Deals could not be read with this key' });
    expect(await stored()).toEqual([]);
    expect((await mine(HIRA)).deals).toEqual([]);
    expect((await mine(KAMRAN)).deals).toEqual([]);
    expect(await syncHubspot()).toMatchObject({ result: 'ok', error: null });
    expect((await mine(KAMRAN)).deals.map((d: { name: string }) => d.name)).toEqual(['Big contract']);
    expect((await mine(HIRA)).deals.map((d: { name: string }) => d.name)).toContain('Website rebuild');
    expect(await dealsTable()).toBe(snapshotBefore);
  });

  it('unlinking an owner stops showing its deals to the person at once, before any sync (final security review M1)', async () => {
    expect((await mine(KAMRAN)).deals.map((d: { name: string }) => d.name)).toEqual(['Big contract']);
    await as(CTO).put(`${API}/integrations/hubspot/users/102`).send({ empId: null }).expect(200);
    expect((await mine(KAMRAN)).deals).toEqual([]);
    expect((await as(DIRECTOR).get(`${API}/sales/hubspot-deals?empId=${KAMRAN}`).expect(200)).body.deals).toEqual([]);
    expect((await stored()).some((r) => r.ownerExternalId === '102')).toBe(false);
    expect((await mine(HIRA)).deals.map((d: { name: string }) => d.name)).toContain('Website rebuild'); // other owners untouched
    // Linked again: the next sync shows them again.
    await as(CTO).put(`${API}/integrations/hubspot/users/102`).send({ empId: KAMRAN }).expect(200);
    expect(await syncHubspot()).toMatchObject({ result: 'ok', error: null });
    expect((await mine(KAMRAN)).deals.map((d: { name: string }) => d.name)).toEqual(['Big contract']);
    expect(await dealsTable()).toBe(snapshotBefore);
  });
});

// ================================================================================================= AC3.9, calls

describe('HubSpot calls (AC3.9) nothing before the start day, and the company day ends at 2:00 AM', () => {
  it('a call before the day the connection started is never stored; one at its very first moment is; one in the future is not', async () => {
    const x = addDays(today, -1);
    await prisma.integrationConnection.update({ where: { tool: 'hubspot' }, data: { syncFrom: new Date(`${x}T00:00:00.000Z`) } });
    const since = companyDayRange(x).start;
    const before = addCall({ at: new Date(since.getTime() - 1), owner: '102', email: 'before-start@x-hsd.test' });
    const atStart = addCall({ at: since, owner: '102', email: 'at-start@x-hsd.test' });
    const future = addCall({ at: new Date(t.clock.now().getTime() + 60 * MIN), owner: '102', email: 'future@x-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1 });
    expect(await item('hubspot', `call:${before}`)).toBeNull();
    expect(await item('hubspot', `call:${future}`)).toBeNull();
    expect(await item('hubspot', `call:${atStart}`)).toMatchObject({ employeeId: ids[KAMRAN], occurredAt: since });
    expect(await callsOf(KAMRAN, x)).toBe(1);
    expect(await callsOf(KAMRAN, addDays(x, -1))).toBe(0);
  });

  it('a call at 01:30 Pakistan time counts on the previous company day, not on the calendar day it happened', async () => {
    const x = addDays(today, -1);
    const late = pkInstant(today, 90); // 01:30 on the calendar date `today`
    expect(pkDate(late)).toBe(today);
    expect(companyDay(late)).toBe(x); // still the evening's company day
    const beforeToday = await callsOf(HIRA, today);
    const beforePrev = await callsOf(HIRA, x);
    const id = addCall({ at: late, owner: '101', email: 'night@x-hsd.test' });
    expect(await syncHubspot()).toMatchObject({ result: 'ok', items: 1 });
    expect(await item('hubspot', `call:${id}`)).toMatchObject({ employeeId: ids[HIRA], occurredAt: late });
    expect(await callsOf(HIRA, x)).toBe(beforePrev + 1);
    expect(await callsOf(HIRA, today)).toBe(beforeToday);
    expect((await activity(HIRA, x)).counts.call).toBe(beforePrev + 1);
    expect((await activity(HIRA)).counts.call).toBe(beforeToday);
    // one minute after 2:00 AM is the next day's work
    const early = pkInstant(today, 121);
    if (early.getTime() <= t.clock.now().getTime()) {
      const next = addCall({ at: early, owner: '101', email: 'morning@x-hsd.test' });
      expect(await syncHubspot()).toMatchObject({ items: 1 });
      expect(await item('hubspot', `call:${next}`)).toMatchObject({ employeeId: ids[HIRA] });
      expect(await callsOf(HIRA, today)).toBe(beforeToday + 1);
      expect(await callsOf(HIRA, x)).toBe(beforePrev + 1);
    }
    await prisma.integrationConnection.update({ where: { tool: 'hubspot' }, data: { syncFrom: new Date(`${today}T00:00:00.000Z`) } });
  });
});

// ============================================================================================ read only, no text kept

describe('HubSpot (AC1.6 for this file) read only, and no call or meeting text is kept', () => {
  it('every request was a GET, or a POST to /search or /batch/read, to HubSpot only, with the key in the header only', () => {
    expect(hubspot.requests.length).toBeGreaterThan(50);
    for (const r of hubspot.requests) {
      expect(r.url.hostname).toBe('api.hubapi.com');
      if (r.method === 'POST') expect(/\/(search|batch\/read)$/.test(r.url.pathname), r.url.pathname).toBe(true);
      else expect(r.method, r.url.pathname).toBe('GET');
      expect(r.url.toString()).not.toContain(hubspot.key);
      expect(r.headers.Authorization).toBe(`Bearer ${hubspot.key}`);
    }
    // each kind of read was made, and nothing else was
    const seen = new Set(hubspot.requests.map((r) => `${r.method} ${r.url.pathname}`));
    for (const expected of [
      'GET /crm/v3/owners',
      'GET /crm/v3/pipelines/deals',
      'POST /crm/v3/objects/calls/search',
      'POST /crm/v3/objects/meetings/search',
      'POST /crm/v3/objects/contacts/search',
      'POST /crm/v3/objects/deals/search',
      'POST /crm/v4/associations/calls/contacts/batch/read',
      'POST /crm/v4/associations/meetings/contacts/batch/read',
      'POST /crm/v3/objects/contacts/batch/read',
    ]) {
      expect(seen.has(expected), expected).toBe(true);
    }
    expect(seen.size).toBe(9);
    expect(hubspot.unexpected).toEqual([]);
    // emails are never read
    expect(hubspot.requests.some((r) => /email/i.test(r.url.pathname.replace('/contacts/', '')))).toBe(false);
  });

  it('only the properties needed are asked for: no call or meeting text, title or notes', () => {
    const asked = (object: string) => hubspot.requests.filter((r) => r.url.pathname === `/crm/v3/objects/${object}/search` && (r.body as { limit: number }).limit > 1).flatMap((r) => (r.body as { properties: string[] }).properties);
    for (const p of asked('calls')) expect(['hs_timestamp', 'hs_createdate', 'hs_lastmodifieddate', 'hubspot_owner_id', 'hs_call_direction', 'hs_call_status']).toContain(p);
    for (const p of asked('meetings')) expect(['hs_timestamp', 'hs_meeting_start_time', 'hs_createdate', 'hs_lastmodifieddate', 'hubspot_owner_id', 'hs_meeting_outcome']).toContain(p);
    for (const batch of hubspot.requests.filter((r) => r.url.pathname === '/crm/v3/objects/contacts/batch/read')) expect((batch.body as { properties: string[] }).properties).toEqual(['email']);
  });

  it('no call or meeting text is stored anywhere, not even in the raw answers', async () => {
    const raw = await prisma.integrationRawResponse.findMany({ where: { tool: 'hubspot' } });
    expect(raw.length).toBeGreaterThan(0);
    expect(JSON.stringify(raw)).not.toContain(SECRET_TEXT);
    const found = await prisma.$queryRaw<Array<{ n: number }>>`
      SELECT (SELECT count(*) FROM integration_items i WHERE to_jsonb(i)::text LIKE ${`%${SECRET_TEXT}%`})
           + (SELECT count(*) FROM sales_activities a WHERE to_jsonb(a)::text LIKE ${`%${SECRET_TEXT}%`})
           + (SELECT count(*) FROM integration_hubspot_deals d WHERE to_jsonb(d)::text LIKE ${`%${SECRET_TEXT}%`}) AS n`;
    expect(Number(found[0].n)).toBe(0);
    expect(JSON.stringify(raw)).not.toContain(hubspot.key);
  });
});

// =================================================================================== removing the HubSpot connection

describe('HubSpot removed: the deals it brought are removed with it', () => {
  it('removing the connection (with "confirm again") deletes the stored deals, so nobody sees them any more; the counted items stay', async () => {
    const count = await prisma.integrationHubspotDeal.count();
    expect(count).toBeGreaterThan(0);
    expect((await as(HIRA).get(`${API}/sales/hubspot-deals`).expect(200)).body.deals.length).toBeGreaterThan(0);
    const items = await prisma.integrationItem.count({ where: { tool: 'hubspot' } });
    await t.stepUp(CTO);
    expect((await as(CTO).delete(`${API}/integrations/hubspot`).expect(200)).body).toMatchObject({ tool: 'hubspot', status: 'not_connected', keyLast4: null });
    expect(await prisma.integrationHubspotDeal.count()).toBe(0);
    expect((await as(HIRA).get(`${API}/sales/hubspot-deals`).expect(200)).body.deals).toEqual([]);
    expect((await as(DIRECTOR).get(`${API}/sales/hubspot-deals?empId=${KAMRAN}`).expect(200)).body.deals).toEqual([]);
    const audit = await prisma.auditLog.findMany({ where: { action: 'integrations.removed', targetId: 'hubspot' } });
    expect(audit).toHaveLength(1);
    expect(audit[0].details).toMatchObject({ dealsRemoved: count });
    expect(await prisma.integrationItem.count({ where: { tool: 'hubspot' } })).toBe(items);
  });
});
