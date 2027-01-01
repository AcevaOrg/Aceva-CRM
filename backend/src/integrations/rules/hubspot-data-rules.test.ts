import { describe, expect, it } from 'vitest';
import type { IntegrationItemKind, IntegrationTool } from '@aceva/contracts';
import { BACKDATED_AFTER_MS, COUNTED_CALL_STATUSES, hubspotAmount, hubspotCall, hubspotContact, hubspotContactEmail, hubspotDeal, hubspotMeeting, hubspotPipelineLabels, importFileOwner } from './hubspot-rules';
import { callPartners, pickSameCall, SAME_CALL_WINDOW_MS, type DuplicateCandidate, type SameEmailFacts } from './item-rules';

/**
 * Module 16, HubSpot slices 4 to 6 (docs/PLAN-HUBSPOT.md, AC3.6 to AC3.9 for calls, AC4, AC5, AC6): calls, meetings,
 * contacts and deals as Aceva keeps them, and "the same call seen by Apollo and HubSpot". Pure: no database, no network.
 */

const TS = '2026-12-15T10:00:00.000Z';
const TS_MS = Date.parse(TS);
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

const call = (over: Record<string, unknown> = {}, id: unknown = '501') => ({
  id,
  properties: { hs_timestamp: TS, hubspot_owner_id: '101', hs_call_direction: 'OUTBOUND', hs_call_status: 'COMPLETED', ...over },
});

describe('hubspotCall', () => {
  it('keeps an outbound completed call: id as text, owner, time, not back-dated', () => {
    expect(hubspotCall(call())).toEqual({ id: '501', kind: 'call', ownerId: '101', occurredAt: new Date(TS), backdated: false });
    // HubSpot ids may arrive as numbers
    expect(hubspotCall(call({}, 502))?.id).toBe('502');
  });

  it.each(['COMPLETED', 'BUSY', 'NO_ANSWER', 'FAILED'])('counts a call with the final status %s', (status) => {
    expect(hubspotCall(call({ hs_call_status: status }))).not.toBeNull();
    expect(COUNTED_CALL_STATUSES.has(status)).toBe(true);
  });

  it.each(['CANCELED', 'QUEUED', 'IN_PROGRESS', 'RINGING', 'CONNECTING', 'CANCELLED', 'SOMETHING_NEW', ''])('gives nothing for the status "%s"', (status) => {
    expect(hubspotCall(call({ hs_call_status: status }))).toBeNull();
  });

  it('gives nothing without a status', () => {
    const c = call();
    delete (c.properties as Record<string, unknown>).hs_call_status;
    expect(hubspotCall(c)).toBeNull();
  });

  it('reads direction and status in any letter case and with spaces around', () => {
    expect(hubspotCall(call({ hs_call_direction: ' outbound ', hs_call_status: ' completed ' }))).not.toBeNull();
  });

  it.each(['INBOUND', 'inbound', '', 'OTHER'])('is not a call made when the direction is "%s"', (direction) => {
    expect(hubspotCall(call({ hs_call_direction: direction }))).toBeNull();
  });

  it('gives nothing without a direction, an owner, a time, or an id', () => {
    for (const key of ['hs_call_direction', 'hubspot_owner_id', 'hs_timestamp']) {
      const c = call();
      delete (c.properties as Record<string, unknown>)[key];
      expect(hubspotCall(c), key).toBeNull();
    }
    expect(hubspotCall(call({}, null))).toBeNull();
    expect(hubspotCall(call({}, ''))).toBeNull();
    expect(hubspotCall({ id: '1' })).toBeNull();
    expect(hubspotCall({ id: '1', properties: 'oops' })).toBeNull();
    expect(hubspotCall({ id: '1', properties: [] })).toBeNull();
  });

  it('skips a call with a bad id, a bad owner id or a time that is not a time', () => {
    expect(hubspotCall(call({}, 'has space'))).toBeNull();
    expect(hubspotCall(call({}, 'x'.repeat(41)))).toBeNull();
    expect(hubspotCall(call({}, 'x'.repeat(40)))).not.toBeNull();
    expect(hubspotCall(call({ hubspot_owner_id: 'a b' }))).toBeNull();
    expect(hubspotCall(call({ hs_timestamp: 'not a time' }))).toBeNull();
    expect(hubspotCall(call({ hs_timestamp: '   ' }))).toBeNull();
  });

  it('reads the time as ISO text or as milliseconds (text)', () => {
    expect(hubspotCall(call({ hs_timestamp: String(TS_MS) }))?.occurredAt).toEqual(new Date(TS_MS));
    expect(hubspotCall(call({ hs_timestamp: '2026-12-15T15:00:00+05:00' }))?.occurredAt).toEqual(new Date(TS));
    expect(hubspotCall(call({ hs_timestamp: TS }))?.occurredAt).toEqual(new Date(TS_MS));
  });

  describe('back-dated (logged in HubSpot more than 48 hours after it happened)', () => {
    const created = (offsetMs: number, form: 'iso' | 'ms' = 'iso') => hubspotCall(call({ hs_createdate: form === 'iso' ? iso(TS_MS + offsetMs) : String(TS_MS + offsetMs) }))?.backdated;

    it('is true when hs_createdate is more than 48 hours after hs_timestamp', () => {
      expect(created(BACKDATED_AFTER_MS + 1)).toBe(true);
      expect(created(3 * 24 * HOUR)).toBe(true);
      expect(created(3 * 24 * HOUR, 'ms')).toBe(true);
    });

    it('is false at exactly 48 hours, and for anything made sooner', () => {
      expect(created(BACKDATED_AFTER_MS)).toBe(false);
      expect(created(BACKDATED_AFTER_MS - 1)).toBe(false);
      expect(created(HOUR)).toBe(false);
      expect(created(0)).toBe(false);
    });

    it('is false when the call was created before its own time (a call booked ahead)', () => {
      expect(created(-5 * 24 * HOUR)).toBe(false);
    });

    it('is false without a creation time, or with one that is not a time', () => {
      expect(hubspotCall(call())?.backdated).toBe(false);
      expect(hubspotCall(call({ hs_createdate: 'garbage' }))?.backdated).toBe(false);
      expect(hubspotCall(call({ hs_createdate: '' }))?.backdated).toBe(false);
    });

    it('is 48 hours by the constant', () => {
      expect(BACKDATED_AFTER_MS).toBe(48 * HOUR);
    });
  });
});

const meeting = (over: Record<string, unknown> = {}, id: unknown = '701') => ({
  id,
  properties: { hs_timestamp: TS, hs_meeting_start_time: iso(TS_MS + 2 * HOUR), hubspot_owner_id: '102', ...over },
});

describe('hubspotMeeting', () => {
  it('uses the start time', () => {
    expect(hubspotMeeting(meeting())).toEqual({ id: '701', kind: 'meeting', ownerId: '102', occurredAt: new Date(TS_MS + 2 * HOUR), backdated: false });
  });

  it('falls back to hs_timestamp without a start time, or with one that is not a time', () => {
    const m = meeting();
    delete (m.properties as Record<string, unknown>).hs_meeting_start_time;
    expect(hubspotMeeting(m)?.occurredAt).toEqual(new Date(TS));
    expect(hubspotMeeting(meeting({ hs_meeting_start_time: 'nonsense' }))?.occurredAt).toEqual(new Date(TS));
    expect(hubspotMeeting(meeting({ hs_meeting_start_time: '' }))?.occurredAt).toEqual(new Date(TS));
  });

  it('reads the start time as milliseconds (text) too', () => {
    expect(hubspotMeeting(meeting({ hs_meeting_start_time: String(TS_MS + HOUR) }))?.occurredAt).toEqual(new Date(TS_MS + HOUR));
  });

  it('gives null for a cancelled meeting in any letter case', () => {
    for (const outcome of ['CANCELED', 'canceled', ' Canceled ']) expect(hubspotMeeting(meeting({ hs_meeting_outcome: outcome })), outcome).toBeNull();
  });

  it.each(['SCHEDULED', 'COMPLETED', 'RESCHEDULED', 'NO_SHOW', ''])('keeps a meeting with the outcome "%s"', (outcome) => {
    expect(hubspotMeeting(meeting({ hs_meeting_outcome: outcome }))).not.toBeNull();
  });

  it('gives null without an owner, any time, or a good id', () => {
    const noOwner = meeting();
    delete (noOwner.properties as Record<string, unknown>).hubspot_owner_id;
    expect(hubspotMeeting(noOwner)).toBeNull();
    expect(hubspotMeeting({ id: '1', properties: { hubspot_owner_id: '1' } })).toBeNull();
    expect(hubspotMeeting(meeting({}, null))).toBeNull();
    expect(hubspotMeeting(meeting({}, 'bad id!'))).toBeNull();
  });

  it('counts back-dating from the start time of the meeting', () => {
    const start = TS_MS;
    expect(hubspotMeeting(meeting({ hs_meeting_start_time: iso(start), hs_createdate: iso(start + 3 * 24 * HOUR) }))?.backdated).toBe(true);
    expect(hubspotMeeting(meeting({ hs_meeting_start_time: iso(start), hs_createdate: iso(start + HOUR) }))?.backdated).toBe(false);
    // a meeting booked a week ahead is not back-dated
    expect(hubspotMeeting(meeting({ hs_meeting_start_time: iso(start + 7 * 24 * HOUR), hs_createdate: iso(start) }))?.backdated).toBe(false);
  });
});

const contact = (over: Record<string, unknown> = {}, id: unknown = '901') => ({
  id,
  properties: { email: 'Ali.Khan@Example.TEST ', firstname: 'Ali', lastname: 'Khan', jobtitle: 'CTO', company: 'Example Ltd', createdate: TS, hubspot_owner_id: '101', ...over },
});

describe('hubspotContact', () => {
  it('reads a contact: lower-cased email, name, title, company, created time', () => {
    expect(hubspotContact(contact())).toEqual({
      id: '901',
      ownerId: '101',
      name: 'Ali Khan',
      email: 'ali.khan@example.test',
      title: 'CTO',
      company: 'Example Ltd',
      createdAt: new Date(TS),
      optedOut: false,
      addedBy: null,
      importFile: null,
    });
  });

  it('needs a name: first name, last name, or both; neither gives null', () => {
    expect(hubspotContact(contact({ lastname: undefined }))?.name).toBe('Ali');
    expect(hubspotContact(contact({ firstname: undefined }))?.name).toBe('Khan');
    expect(hubspotContact(contact({ firstname: ' ', lastname: '' }))).toBeNull();
    expect(hubspotContact(contact({ firstname: undefined, lastname: undefined }))).toBeNull();
    expect(hubspotContact(contact({ firstname: null, lastname: null }))).toBeNull();
  });

  it('needs an email that looks like one, an owner, a creation time and an id', () => {
    for (const email of ['', 'not-an-email', 'a@b', 'two@@x.test', 'sp ace@x.test', undefined]) expect(hubspotContact(contact({ email })), String(email)).toBeNull();
    expect(hubspotContact(contact({ email: `${'a'.repeat(250)}@x.test` }))).toBeNull();
    expect(hubspotContact(contact({ hubspot_owner_id: undefined }))).toBeNull();
    expect(hubspotContact(contact({ createdate: 'later' }))).toBeNull();
    expect(hubspotContact(contact({ createdate: undefined }))).toBeNull();
    expect(hubspotContact(contact({}, null))).toBeNull();
  });

  it('sets optedOut from hs_email_optout (true as text or boolean, any case); anything else is not opted out', () => {
    for (const v of ['true', 'TRUE', ' True ', true]) expect(hubspotContact(contact({ hs_email_optout: v }))?.optedOut, String(v)).toBe(true);
    for (const v of ['false', '', undefined, null, 'yes', '1', 1, false]) expect(hubspotContact(contact({ hs_email_optout: v }))?.optedOut, String(v)).toBe(false);
  });

  it('caps the name, title and company at 200 characters, and gives null for an empty title or company', () => {
    const long = 'x'.repeat(300);
    const c = hubspotContact(contact({ firstname: long, lastname: '', jobtitle: long, company: long }))!;
    expect(c.name).toHaveLength(200);
    expect(c.title).toHaveLength(200);
    expect(c.company).toHaveLength(200);
    const bare = hubspotContact(contact({ jobtitle: '  ', company: undefined }))!;
    expect(bare.title).toBeNull();
    expect(bare.company).toBeNull();
  });

  it('reads the created time as milliseconds (text)', () => {
    expect(hubspotContact(contact({ createdate: String(TS_MS) }))?.createdAt).toEqual(new Date(TS_MS));
  });
});

describe('hubspotContactEmail', () => {
  it('gives the id and the lower-cased email', () => {
    expect(hubspotContactEmail({ id: 77, properties: { email: ' Ayesha@A-Test.COM ' } })).toEqual({ id: '77', email: 'ayesha@a-test.com' });
  });

  it('gives null without an id, without an email, or with an email that is not one', () => {
    expect(hubspotContactEmail({ properties: { email: 'a@b.test' } })).toBeNull();
    expect(hubspotContactEmail({ id: '1', properties: {} })).toBeNull();
    expect(hubspotContactEmail({ id: '1' })).toBeNull();
    expect(hubspotContactEmail({ id: '1', properties: { email: 'nope' } })).toBeNull();
    expect(hubspotContactEmail({ id: 'bad id', properties: { email: 'a@b.test' } })).toBeNull();
  });
});

const deal = (over: Record<string, unknown> = {}, id: unknown = '801') => ({
  id,
  properties: {
    dealname: 'Website rebuild',
    pipeline: 'default',
    dealstage: 'appointmentscheduled',
    amount: '1500.5',
    deal_currency_code: 'eur',
    closedate: TS,
    hs_is_closed: 'false',
    hs_is_closed_won: 'false',
    hubspot_owner_id: '101',
    hs_lastmodifieddate: '2026-12-15T11:00:00.000Z',
    ...over,
  },
});

describe('hubspotDeal', () => {
  it('reads a deal; the amount has 2 decimals and the currency is upper case', () => {
    expect(hubspotDeal(deal())).toEqual({
      id: '801',
      ownerId: '101',
      name: 'Website rebuild',
      pipelineId: 'default',
      stageId: 'appointmentscheduled',
      amount: '1500.50',
      currencyCode: 'EUR',
      closeDate: new Date(TS),
      closed: false,
      won: false,
      updatedAt: new Date('2026-12-15T11:00:00.000Z'),
    });
  });

  it('normalises amounts to 2 decimals, and never converts them', () => {
    expect(hubspotDeal(deal({ amount: '1000' }))?.amount).toBe('1000.00');
    expect(hubspotDeal(deal({ amount: '0' }))?.amount).toBe('0.00');
    expect(hubspotDeal(deal({ amount: '10.999' }))?.amount).toBe('11.00');
    expect(hubspotDeal(deal({ amount: '-5' }))?.amount).toBe('-5.00');
    expect(hubspotDeal(deal({ amount: '2500000.75' }))?.amount).toBe('2500000.75');
    expect(hubspotDeal(deal({ amount: '1234567890123456' }))?.amount).toBe('1234567890123456.00');
  });

  it.each(['abc', '1,000', '1e5', '$5', '12.', '.5', '1 000', '', '   ', 'NaN', 'Infinity', '12345678901234567'])('a bad amount "%s" gives null (the deal is still kept)', (amount) => {
    const d = hubspotDeal(deal({ amount }));
    expect(d).not.toBeNull();
    expect(d!.amount).toBeNull();
  });

  it('gives a null amount when there is none', () => {
    expect(hubspotDeal(deal({ amount: undefined }))?.amount).toBeNull();
    expect(hubspotDeal(deal({ amount: null }))?.amount).toBeNull();
  });

  it('keeps the currency only when it is exactly 3 letters', () => {
    expect(hubspotDeal(deal({ deal_currency_code: 'pkr' }))?.currencyCode).toBe('PKR');
    expect(hubspotDeal(deal({ deal_currency_code: ' usd ' }))?.currencyCode).toBe('USD');
    for (const code of ['US', 'USDX', 'U5D', '123', '', 'US$', undefined]) expect(hubspotDeal(deal({ deal_currency_code: code }))?.currencyCode, String(code)).toBeNull();
  });

  it('is won only when it is also closed', () => {
    expect(hubspotDeal(deal({ hs_is_closed: 'true', hs_is_closed_won: 'true' }))).toMatchObject({ closed: true, won: true });
    expect(hubspotDeal(deal({ hs_is_closed: 'true', hs_is_closed_won: 'false' }))).toMatchObject({ closed: true, won: false });
    expect(hubspotDeal(deal({ hs_is_closed: 'false', hs_is_closed_won: 'true' }))).toMatchObject({ closed: false, won: false });
    expect(hubspotDeal(deal({ hs_is_closed: undefined, hs_is_closed_won: 'true' }))).toMatchObject({ closed: false, won: false });
    expect(hubspotDeal(deal({ hs_is_closed: true, hs_is_closed_won: true }))).toMatchObject({ closed: true, won: true });
    expect(hubspotDeal(deal({ hs_is_closed: ' TRUE ', hs_is_closed_won: 'True' }))).toMatchObject({ closed: true, won: true });
  });

  it('caps the name at 200 characters, and names a deal without a name', () => {
    expect(hubspotDeal(deal({ dealname: 'n'.repeat(250) }))?.name).toHaveLength(200);
    expect(hubspotDeal(deal({ dealname: 'n'.repeat(200) }))?.name).toHaveLength(200);
    expect(hubspotDeal(deal({ dealname: '  ' }))?.name).toBe('Unnamed deal');
    expect(hubspotDeal(deal({ dealname: undefined }))?.name).toBe('Unnamed deal');
  });

  it('keeps a deal without an owner (the sync decides what to do with it) and with no close date', () => {
    const d = hubspotDeal(deal({ hubspot_owner_id: undefined, closedate: undefined, pipeline: undefined, dealstage: undefined, hs_lastmodifieddate: undefined }))!;
    expect(d).toMatchObject({ ownerId: null, closeDate: null, pipelineId: null, stageId: null, updatedAt: null });
  });

  it('caps the stage id at 100 characters; reads times as milliseconds too', () => {
    expect(hubspotDeal(deal({ dealstage: 's'.repeat(150) }))?.stageId).toHaveLength(100);
    expect(hubspotDeal(deal({ closedate: String(TS_MS) }))?.closeDate).toEqual(new Date(TS_MS));
  });

  it('gives null without a usable id', () => {
    expect(hubspotDeal(deal({}, null))).toBeNull();
    expect(hubspotDeal(deal({}, ''))).toBeNull();
    expect(hubspotDeal(deal({}, 'no way'))).toBeNull();
    expect(hubspotDeal({})).toBeNull();
  });
});

describe('hubspotPipelineLabels', () => {
  it('maps pipeline ids and stage ids to their labels', () => {
    const out = hubspotPipelineLabels([
      { id: 'default', label: 'Sales Pipeline', stages: [{ id: 'appointmentscheduled', label: 'Appointment Scheduled' }, { id: 'closedwon', label: 'Closed Won' }] },
      { id: 'p2', label: 'Renewals', stages: [{ id: 'renew1', label: 'Renewal Open' }] },
    ]);
    expect([...out.pipelines]).toEqual([['default', 'Sales Pipeline'], ['p2', 'Renewals']]);
    expect([...out.stages]).toEqual([['appointmentscheduled', 'Appointment Scheduled'], ['closedwon', 'Closed Won'], ['renew1', 'Renewal Open']]);
  });

  it('uses the id when there is no label, and skips what has no id', () => {
    const out = hubspotPipelineLabels([
      { id: 'p1', stages: [{ id: 's1' }, { label: 'No id' }, null as never, 'junk' as never] },
      { label: 'No id either', stages: [{ id: 'lost', label: 'Lost' }] },
    ]);
    expect([...out.pipelines]).toEqual([['p1', 'p1']]);
    expect([...out.stages]).toEqual([['s1', 's1']]);
  });

  it('survives stages that are not a list, and nothing at all', () => {
    expect(hubspotPipelineLabels([{ id: 'p', label: 'P', stages: 'oops' }]).pipelines.get('p')).toBe('P');
    expect(hubspotPipelineLabels([{ id: 'p', label: 'P' }]).stages.size).toBe(0);
    const empty = hubspotPipelineLabels([]);
    expect(empty.pipelines.size).toBe(0);
    expect(empty.stages.size).toBe(0);
  });

  it('caps labels at 200 characters', () => {
    const out = hubspotPipelineLabels([{ id: 'p', label: 'L'.repeat(300), stages: [{ id: 's', label: 'S'.repeat(300) }] }]);
    expect(out.pipelines.get('p')).toHaveLength(200);
    expect(out.stages.get('s')).toHaveLength(200);
  });
});

// ------------------------------------------------------------------------------------------------ the same call

const MIN = 60_000;
const T0 = Date.parse('2026-12-15T10:00:00.000Z');
const facts = (tool: string, email: string | null, atMs: number, kind: IntegrationItemKind = 'call'): SameEmailFacts => ({
  tool: tool as IntegrationTool,
  kind,
  occurredAt: new Date(atMs),
  mailboxAddress: null,
  contactEmail: email,
});
const cand = (id: string, tool: string, email: string | null, atMs: number, kind: IntegrationItemKind = 'call'): DuplicateCandidate => ({ id, ...facts(tool, email, atMs, kind) });
const EMAIL = 'ayesha@a-test.test';

describe('callPartners', () => {
  it('HubSpot pairs with Apollo and every Apollo account pairs with HubSpot; nothing else pairs', () => {
    expect(callPartners('hubspot')).toBe('apollo');
    expect(callPartners('apollo')).toBe('hubspot');
    expect(callPartners('apollo-team-sara')).toBe('hubspot');
    for (const tool of ['mailboxes', 'millionverifier', '', 'salesforce']) expect(callPartners(tool), tool).toBeNull();
  });
});

describe('pickSameCall', () => {
  it('matches a HubSpot call to an Apollo call with the same email 1 minute apart', () => {
    expect(pickSameCall(facts('hubspot', EMAIL, T0 + MIN), [cand('ap1', 'apollo', EMAIL, T0)])).toBe('ap1');
  });

  it('matches in the other direction: an Apollo call to the HubSpot copy', () => {
    expect(pickSameCall(facts('apollo', EMAIL, T0), [cand('hs1', 'hubspot', EMAIL, T0 + MIN)])).toBe('hs1');
    expect(pickSameCall(facts('apollo', EMAIL, T0 + MIN), [cand('hs1', 'hubspot', EMAIL, T0)])).toBe('hs1');
  });

  it('works with an added Apollo account (apollo-<label>) on either side', () => {
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('b1', 'apollo-sara', EMAIL, T0 + 30_000)])).toBe('b1');
    expect(pickSameCall(facts('apollo-sara', EMAIL, T0), [cand('hs1', 'hubspot', EMAIL, T0 - 30_000)])).toBe('hs1');
  });

  it('never matches two Apollo accounts, or an Apollo account with itself', () => {
    expect(pickSameCall(facts('apollo', EMAIL, T0), [cand('x', 'apollo-sara', EMAIL, T0)])).toBeNull();
    expect(pickSameCall(facts('apollo-sara', EMAIL, T0), [cand('x', 'apollo', EMAIL, T0)])).toBeNull();
    expect(pickSameCall(facts('apollo-a', EMAIL, T0), [cand('x', 'apollo-b', EMAIL, T0)])).toBeNull();
    expect(pickSameCall(facts('apollo', EMAIL, T0), [cand('x', 'apollo', EMAIL, T0 + 1)])).toBeNull();
  });

  it('never matches two HubSpot calls', () => {
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('x', 'hubspot', EMAIL, T0 + 1000)])).toBeNull();
  });

  it('never matches with the mailboxes or MillionVerifier', () => {
    expect(pickSameCall(facts('mailboxes', EMAIL, T0), [cand('x', 'hubspot', EMAIL, T0), cand('y', 'apollo', EMAIL, T0)])).toBeNull();
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('x', 'mailboxes', EMAIL, T0)])).toBeNull();
    expect(pickSameCall(facts('apollo', EMAIL, T0), [cand('x', 'mailboxes', EMAIL, T0)])).toBeNull();
    expect(pickSameCall(facts('millionverifier', EMAIL, T0), [cand('x', 'hubspot', EMAIL, T0)])).toBeNull();
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('x', 'millionverifier', EMAIL, T0)])).toBeNull();
  });

  it('does not match a different email', () => {
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('x', 'apollo', 'omar@b-test.test', T0)])).toBeNull();
    expect(pickSameCall(facts('apollo', EMAIL, T0), [cand('x', 'hubspot', 'omar@b-test.test', T0)])).toBeNull();
  });

  it('matches at exactly 2 minutes and not a millisecond more, in both directions of time', () => {
    expect(SAME_CALL_WINDOW_MS).toBe(2 * MIN);
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('x', 'apollo', EMAIL, T0 + 2 * MIN)])).toBe('x');
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('x', 'apollo', EMAIL, T0 - 2 * MIN)])).toBe('x');
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('x', 'apollo', EMAIL, T0 + 2 * MIN + 1)])).toBeNull();
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('x', 'apollo', EMAIL, T0 - 2 * MIN - 1)])).toBeNull();
    expect(pickSameCall(facts('apollo', EMAIL, T0), [cand('x', 'hubspot', EMAIL, T0 + 3 * MIN)])).toBeNull();
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('x', 'apollo', EMAIL, T0 + 24 * 60 * MIN)])).toBeNull();
  });

  it('matches the call at the same instant', () => {
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('x', 'apollo', EMAIL, T0)])).toBe('x');
  });

  it('picks the nearest in time, whatever the order of the candidates', () => {
    const far = cand('far', 'apollo', EMAIL, T0 + 100_000);
    const near = cand('near', 'apollo', EMAIL, T0 - 20_000);
    const mid = cand('mid', 'apollo-sara', EMAIL, T0 + 60_000);
    for (const order of [[far, near, mid], [mid, near, far], [near, far, mid]]) {
      expect(pickSameCall(facts('hubspot', EMAIL, T0), order)).toBe('near');
    }
  });

  it('on a tie keeps the first candidate', () => {
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('first', 'apollo', EMAIL, T0 + MIN), cand('second', 'apollo', EMAIL, T0 - MIN)])).toBe('first');
  });

  it('ignores candidates that are too far or of another email and still finds the right one', () => {
    expect(
      pickSameCall(facts('hubspot', EMAIL, T0), [cand('late', 'apollo', EMAIL, T0 + 10 * MIN), cand('other', 'apollo', 'x@y.test', T0), cand('right', 'apollo', EMAIL, T0 + MIN)]),
    ).toBe('right');
  });

  it('a HubSpot call only matches Apollo calls, even when a HubSpot call is nearer', () => {
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('hs', 'hubspot', EMAIL, T0), cand('ap', 'apollo', EMAIL, T0 + MIN)])).toBe('ap');
    expect(pickSameCall(facts('apollo', EMAIL, T0), [cand('ap2', 'apollo-b', EMAIL, T0), cand('hs', 'hubspot', EMAIL, T0 + MIN)])).toBe('hs');
  });

  it('gives null without a contact email on the item, and ignores candidates without one', () => {
    expect(pickSameCall(facts('hubspot', null, T0), [cand('x', 'apollo', EMAIL, T0), cand('y', 'apollo', null, T0)])).toBeNull();
    expect(pickSameCall(facts('apollo', null, T0), [cand('x', 'hubspot', null, T0)])).toBeNull();
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('x', 'apollo', null, T0)])).toBeNull();
    expect(pickSameCall(facts('hubspot', '', T0), [cand('x', 'apollo', '', T0)])).toBeNull();
  });

  it('only calls match: another kind of item on either side never does', () => {
    expect(pickSameCall(facts('hubspot', EMAIL, T0, 'meeting'), [cand('x', 'apollo', EMAIL, T0, 'call')])).toBeNull();
    expect(pickSameCall(facts('hubspot', EMAIL, T0, 'call'), [cand('x', 'apollo', EMAIL, T0, 'meeting')])).toBeNull();
    expect(pickSameCall(facts('hubspot', EMAIL, T0, 'call'), [cand('x', 'apollo', EMAIL, T0, 'email_sent')])).toBeNull();
    expect(pickSameCall(facts('apollo', EMAIL, T0, 'email_sent'), [cand('x', 'hubspot', EMAIL, T0, 'call')])).toBeNull();
  });

  it('gives null with no candidates', () => {
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [])).toBeNull();
    expect(pickSameCall(facts('apollo', EMAIL, T0), [])).toBeNull();
  });

  it('compares emails exactly (the sync stores them lower case)', () => {
    expect(pickSameCall(facts('hubspot', EMAIL, T0), [cand('x', 'apollo', EMAIL.toUpperCase(), T0)])).toBeNull();
  });
});

describe('hubspotAmount: always fits NUMERIC(18,2), never through a float (security audit M1)', () => {
  it('keeps 2 decimals, rounding half up on the digits', () => {
    expect(hubspotAmount('12500')).toBe('12500.00');
    expect(hubspotAmount('0.005')).toBe('0.01');
    expect(hubspotAmount('0.004')).toBe('0.00');
    expect(hubspotAmount('-12.345')).toBe('-12.35');
    expect(hubspotAmount('-0.001')).toBe('0.00');
  });

  it('keeps every cent of a 16-digit amount', () => {
    expect(hubspotAmount('9999999999999999.99')).toBe('9999999999999999.99');
    expect(hubspotAmount('999999999999999.995')).toBe('1000000000000000.00');
  });

  it('leaves out an amount with more than 16 digits before the point (also after rounding), or not a number', () => {
    for (const v of ['9999999999999999.995', '10000000000000000', '1e5', '12,500', 'abc', '', '.5', null, 12])
      expect(hubspotAmount(v), String(v)).toBeNull();
  });
});

describe('hubspotDeal: dates a database cannot hold are left empty (security audit M1)', () => {
  it('drops a close date before 1970 or from 2200 on, and keeps a normal one', () => {
    const deal = (closedate: string) => hubspotDeal({ id: '1', properties: { closedate, hs_lastmodifieddate: closedate } });
    expect(deal('-010000-01-01T00:00:00Z')?.closeDate).toBeNull();
    expect(deal('-010000-01-01T00:00:00Z')?.updatedAt).toBeNull();
    expect(deal('2200-01-01T00:00:00Z')?.closeDate).toBeNull();
    expect(deal('2027-03-31T00:00:00Z')?.closeDate?.toISOString()).toBe('2027-03-31T00:00:00.000Z');
  });
});

describe('importFileOwner', () => {
  it('reads whose leads a file holds from its name, and never guesses between two', () => {
    expect(importFileOwner('Shahzad_leads_2027-01-01.xlsx')).toBe('ACV-0009');
    expect(importFileOwner('shahzadleads.csv')).toBe('ACV-0009');
    expect(importFileOwner('Shahzamans leads.xlsx')).toBe('ACV-0011');
    expect(importFileOwner('AcevaTech_leads.xlsx')).toBe('ACV-0011');
    expect(importFileOwner('shahzad_and_shahzaman.xlsx')).toBeNull();
    expect(importFileOwner('leads.xlsx')).toBeNull();
    expect(importFileOwner(null)).toBeNull();
  });
});
