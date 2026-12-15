import { describe, expect, it } from 'vitest';
import { HubspotClient, HubspotNotAllowed, MAX_SEARCH_RECORDS, missingScopeIn, RATE_RETRY_MS, timeOf, type HubspotSearch } from './hubspot.client';
import { safeMessage, ToolError } from './tool-error';
import type { ToolFetch } from './tool-http';

const KEY = 'pat-na1-SECRET-KEY-0123456789';

interface Seen {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}
/** The JSON body the client sends (search or batch read), as the fake sees it. */
interface SentBody {
  filterGroups: Array<{ filters: Array<{ propertyName: string; operator: string; value: string }> }>;
  sorts: unknown;
  properties: string[];
  limit: number;
  after?: string;
  inputs: Array<{ id: string }>;
}
type Reply = { status: number; body?: unknown; raw?: string; headers?: Record<string, string> };
type Handler = (request: Seen, index: number) => Reply;

/** A tiny fake HubSpot: records every request and answers with whatever the handler says. */
function fake(handler: Handler) {
  const requests: Seen[] = [];
  const fetcher: ToolFetch = async (url, init) => {
    const seen: Seen = { method: init.method, url: new URL(url), headers: init.headers, body: init.body === undefined ? undefined : JSON.parse(init.body) };
    requests.push(seen);
    const reply = handler(seen, requests.length - 1);
    const headers = reply.headers ?? {};
    return {
      status: reply.status,
      headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
      text: async () => reply.raw ?? JSON.stringify(reply.body ?? {}),
    };
  };
  const waits: Array<{ ms: number; why: string }> = [];
  const client = new HubspotClient(fetcher, async (ms, why) => {
    waits.push({ ms, why });
  });
  return { client, requests, waits, session: () => client.session(KEY) };
}

async function failure(run: Promise<unknown>): Promise<ToolError> {
  try {
    await run;
  } catch (error) {
    expect(error).toBeInstanceOf(ToolError);
    return error as ToolError;
  }
  throw new Error('expected a failure');
}

const ok = (body: unknown, headers?: Record<string, string>): Reply => ({ status: 200, body, headers });
const ISO = (ms: number) => new Date(ms).toISOString();
const T0 = Date.parse('2026-12-01T00:00:00Z');

const callsSearch = (since = new Date(T0)): HubspotSearch => ({ object: 'calls', timeProperty: 'hs_timestamp', since, properties: ['hs_timestamp'] });
const filterValue = (r: Seen) => Number((r.body as SentBody).filterGroups[0].filters[0].value);

/** A HubSpot that holds `records` (sorted by time), serves pages of 200 and refuses `after` of 10,000 or more. */
function searchServer(records: Array<{ id: string; t: number }>) {
  return fake((r) => {
    const body = r.body as SentBody;
    const from = Number(body.filterGroups[0].filters[0].value);
    const after = body.after ? Number(body.after) : 0;
    if (after >= 10_000) return { status: 400, body: { message: 'Cannot page past 10000' } };
    const matching = records.filter((x) => x.t >= from).sort((a, b) => a.t - b.t);
    const page = matching.slice(after, after + body.limit);
    const next = after + body.limit < matching.length ? { paging: { next: { after: String(after + body.limit) } } } : {};
    return ok({ results: page.map((x) => ({ id: x.id, properties: { hs_timestamp: ISO(x.t) } })), ...next });
  });
}

describe('HubSpot client: key and address', () => {
  it('sends the key as a Bearer header and never in the address', async () => {
    const h = fake(() => ok({ results: [] }));
    const s = h.session();
    await h.client.health(s);
    await h.client.owners(s);
    await h.client.search(s, callsSearch());
    await h.client.associations(s, 'calls', 'contacts', ['1']);
    await h.client.pipelines(s);
    expect(h.requests.length).toBeGreaterThan(4);
    for (const r of h.requests) {
      expect(r.headers.Authorization).toBe(`Bearer ${KEY}`);
      expect(r.url.toString()).not.toContain(KEY);
      expect(r.url.hostname).toBe('api.hubapi.com');
      expect(JSON.stringify(r.body ?? '')).not.toContain(KEY);
    }
  });

  it('health reads one owner, and refuses an answer without results', async () => {
    const h = fake(() => ok({ results: [] }));
    await h.client.health(h.session());
    expect(h.requests[0].url.pathname).toBe('/crm/v3/owners');
    expect(h.requests[0].url.searchParams.get('limit')).toBe('1');
    const bad = fake(() => ok({ nothing: true }));
    expect((await failure(bad.client.health(bad.session()))).code).toBe('bad_response');
  });
});

describe('HubSpot client: owners', () => {
  it('follows paging.next.after until there is no next page', async () => {
    const h = fake((r) => {
      const after = r.url.searchParams.get('after');
      if (!after) return ok({ results: [{ id: '1' }, { id: '2' }], paging: { next: { after: 'a2' } } });
      if (after === 'a2') return ok({ results: [{ id: '3' }], paging: { next: { after: 'a3' } } });
      return ok({ results: [{ id: '4' }] });
    });
    const owners = await h.client.owners(h.session());
    expect(owners.map((o) => o.id)).toEqual(['1', '2', '3', '4']);
    expect(h.requests.map((r) => r.url.searchParams.get('after'))).toEqual([null, 'a2', 'a3']);
    expect(h.requests.every((r) => r.url.searchParams.get('archived') === 'false' && r.method === 'GET')).toBe(true);
  });

  it('can ask for the archived owners', async () => {
    const h = fake(() => ok({ results: [] }));
    await h.client.owners(h.session(), true);
    expect(h.requests[0].url.searchParams.get('archived')).toBe('true');
  });

  it('ignores items that are not objects', async () => {
    const h = fake(() => ok({ results: [{ id: '1' }, null, 'x', [1]] }));
    expect(await h.client.owners(h.session())).toEqual([{ id: '1' }]);
  });
});

describe('HubSpot client: search', () => {
  it('asks for pages of 200, oldest first, from the given time, and follows after', async () => {
    const records = Array.from({ length: 450 }, (_, i) => ({ id: `r${i}`, t: T0 + i * 1000 }));
    const h = searchServer(records);
    const out = await h.client.search(h.session(), callsSearch());
    expect(out).toHaveLength(450);
    expect(h.requests).toHaveLength(3);
    const first = h.requests[0].body as SentBody;
    expect(first.limit).toBe(200);
    expect(first.sorts).toEqual([{ propertyName: 'hs_timestamp', direction: 'ASCENDING' }]);
    expect(first.filterGroups[0].filters[0]).toEqual({ propertyName: 'hs_timestamp', operator: 'GTE', value: String(T0) });
    expect(first.properties).toEqual(['hs_timestamp']);
    expect(first.after).toBeUndefined();
    expect((h.requests[1].body as SentBody).after).toBe('200');
    expect(h.requests.every((r) => r.method === 'POST' && r.url.pathname === '/crm/v3/objects/calls/search')).toBe(true);
  });

  it('adds extra filters next to the time filter', async () => {
    const h = fake(() => ok({ results: [] }));
    await h.client.search(h.session(), { ...callsSearch(), filters: [{ propertyName: 'hubspot_owner_id', operator: 'EQ', value: '7' }] });
    expect((h.requests[0].body as SentBody).filterGroups[0].filters).toHaveLength(2);
  });

  it('returns an empty list for an empty answer', async () => {
    const h = fake(() => ok({ results: [] }));
    expect(await h.client.search(h.session(), callsSearch())).toEqual([]);
    expect(h.requests).toHaveLength(1);
  });

  it('starts again from the newest time before HubSpot\'s 10,000 cap, and never repeats a record', async () => {
    // 12,000 records, one per second, so every time is different.
    const records = Array.from({ length: 12_000 }, (_, i) => ({ id: `r${i}`, t: T0 + i * 1000 }));
    const h = searchServer(records);
    const out = await h.client.search(h.session(), callsSearch());
    const ids = out.map((r) => r.id as string);
    expect(ids).toHaveLength(12_000);
    expect(new Set(ids).size).toBe(12_000);
    expect(ids[0]).toBe('r0');
    expect(ids.at(-1)).toBe('r11999');
    // No request ever went past the cap, and a second search started from a later time.
    expect(h.requests.every((r) => Number((r.body as SentBody).after ?? 0) < 10_000)).toBe(true);
    const restarts = h.requests.filter((r) => (r.body as SentBody).after === undefined);
    expect(restarts.length).toBeGreaterThanOrEqual(2);
    expect(filterValue(restarts[1])).toBeGreaterThan(T0);
  });

  it('skips the records it already has when the restart re-reads the last time', async () => {
    const records = Array.from({ length: 10_500 }, (_, i) => ({ id: `r${i}`, t: T0 + i * 1000 }));
    const h = searchServer(records);
    const out = await h.client.search(h.session(), callsSearch());
    expect(out.map((r) => r.id)).toEqual(records.map((r) => r.id));
  });

  it('stops when more than 10,000 records share one time (the next sync carries on)', async () => {
    const records = Array.from({ length: 10_500 }, (_, i) => ({ id: `r${i}`, t: T0 }));
    const h = searchServer(records);
    const out = await h.client.search(h.session(), callsSearch());
    expect(out.length).toBeLessThanOrEqual(10_000);
    expect(out.length).toBeGreaterThan(0);
    expect(new Set(out.map((r) => r.id)).size).toBe(out.length);
    expect(h.requests.every((r) => Number((r.body as SentBody).after ?? 0) < 10_000)).toBe(true);
    expect(h.requests.length).toBeLessThan(120); // it did not loop
  });

  it('stops at MAX_SEARCH_RECORDS', async () => {
    // Every request returns 200 brand new ids at rising times, with no end.
    let n = 0;
    const h = fake(() => {
      const results = Array.from({ length: 200 }, () => {
        n++;
        return { id: `x${n}`, properties: { hs_timestamp: ISO(T0 + n * 1000) } };
      });
      return ok({ results, paging: { next: { after: String(n) } } });
    });
    const out = await h.client.search(h.session(), callsSearch());
    expect(out).toHaveLength(MAX_SEARCH_RECORDS);
  });
});

describe('HubSpot client: associations', () => {
  it('reads 100 ids per request (250 ids = 3 requests) and joins the answers', async () => {
    const h = fake((r) => {
      const inputs = (r.body as SentBody).inputs as Array<{ id: string }>;
      return ok({ results: inputs.map((i) => ({ from: { id: i.id }, to: [{ toObjectId: `c${i.id}` }, { toObjectId: 900 }] })) });
    });
    const ids = Array.from({ length: 250 }, (_, i) => String(i + 1));
    const map = await h.client.associations(h.session(), 'calls', 'contacts', ids);
    expect(h.requests).toHaveLength(3);
    expect(h.requests.map((r) => (r.body as SentBody).inputs.length)).toEqual([100, 100, 50]);
    expect(h.requests.every((r) => r.method === 'POST' && r.url.pathname === '/crm/v4/associations/calls/contacts/batch/read')).toBe(true);
    expect(map.size).toBe(250);
    expect(map.get('7')).toEqual(['c7', '900']);
  });

  it('sends nothing for no ids, and tolerates records without a from id or without targets', async () => {
    const h = fake(() => ok({ results: [{ from: {}, to: [] }, { from: { id: '5' } }] }));
    expect((await h.client.associations(h.session(), 'calls', 'contacts', [])).size).toBe(0);
    expect(h.requests).toHaveLength(0);
    const map = await h.client.associations(h.session(), 'deals', 'contacts', ['5']);
    expect(map.get('5')).toEqual([]);
    expect(map.size).toBe(1);
  });
});

describe('HubSpot client: pipelines and probes', () => {
  it('reads the deal pipelines with a GET', async () => {
    const h = fake(() => ok({ results: [{ id: 'default', stages: [] }] }));
    expect(await h.client.pipelines(h.session())).toEqual([{ id: 'default', stages: [] }]);
    expect(h.requests[0].method).toBe('GET');
    expect(h.requests[0].url.pathname).toBe('/crm/v3/pipelines/deals');
  });

  it('missingScope: null when readable, the scope name on 403, empty text when HubSpot named none, other failures pass through', async () => {
    const readable = fake(() => ok({ results: [] }));
    expect(await readable.client.missingScope(readable.session(), 'calls')).toBeNull();
    expect((readable.requests[0].body as SentBody).limit).toBe(1);

    const named = fake(() => ({ status: 403, body: { errors: [{ context: { requiredGranularScopes: ['crm.objects.calls.read'] } }] } }));
    expect(await named.client.missingScope(named.session(), 'calls')).toBe('crm.objects.calls.read');

    const unnamed = fake(() => ({ status: 403, body: {} }));
    expect(await unnamed.client.missingScope(unnamed.session(), 'deals')).toBe('');

    const dead = fake(() => ({ status: 401 }));
    expect((await failure(dead.client.missingScope(dead.session(), 'deals'))).code).toBe('bad_key');
  });
});

describe('HubSpot client: error mapping', () => {
  it('401 is a bad key, in safe words that never contain the key', async () => {
    const h = fake(() => ({ status: 401, body: { message: `invalid key ${KEY}` } }));
    const error = await failure(h.client.owners(h.session()));
    expect(error.code).toBe('bad_key');
    expect(error.message).toBe('HubSpot did not accept the key');
    expect(safeMessage(error)).not.toContain(KEY);
  });

  it('403 is HubspotNotAllowed with the scope from requiredGranularScopes or requiredScopes', async () => {
    for (const key of ['requiredGranularScopes', 'requiredScopes']) {
      const h = fake(() => ({ status: 403, body: { errors: [{ context: { [key]: ['crm.objects.deals.read'] } }] } }));
      const error = await failure(h.client.owners(h.session()));
      expect(error).toBeInstanceOf(HubspotNotAllowed);
      expect((error as HubspotNotAllowed).scope).toBe('crm.objects.deals.read');
      expect(error.code).toBe('bad_key');
      expect(error.message).toContain('crm.objects.deals.read');
    }
  });

  it('403 shows no scope when its name has bad characters or the answer has none', async () => {
    const bodies = [
      { errors: [{ context: { requiredScopes: ['<script>alert(1)</script>'] } }] },
      { errors: [{ context: { requiredScopes: [`crm.${KEY} leak`] } }] },
      { errors: [{ context: { requiredScopes: ['Crm.Objects.Read'] } }] },
      { errors: [{ context: { requiredScopes: ['a'.repeat(81)] } }] },
      { errors: [{ context: { requiredScopes: [42, null] } }] },
      { errors: 'nope' },
      { message: 'forbidden' },
    ];
    for (const body of bodies) {
      const h = fake(() => ({ status: 403, body }));
      const error = (await failure(h.client.owners(h.session()))) as HubspotNotAllowed;
      expect(error).toBeInstanceOf(HubspotNotAllowed);
      expect(error.scope).toBeNull();
      expect(error.message).toBe('The HubSpot key is not allowed to read this');
      expect(error.message).not.toContain(KEY);
    }
  });

  it('403 takes the first clean scope when an earlier one is not clean', async () => {
    const h = fake(() => ({ status: 403, body: { errors: [{ context: { requiredScopes: ['bad scope!', 'crm.objects.contacts.read'] } }] } }));
    expect(((await failure(h.client.owners(h.session()))) as HubspotNotAllowed).scope).toBe('crm.objects.contacts.read');
  });

  it('5xx is unavailable', async () => {
    for (const status of [500, 502, 503]) {
      const h = fake(() => ({ status, body: { message: `boom ${KEY}` } }));
      const error = await failure(h.client.owners(h.session()));
      expect(error.code).toBe('unavailable');
      expect(error.message).not.toContain(KEY);
    }
  });

  it('anything else that is not 2xx, and non-object JSON, is bad_response', async () => {
    for (const reply of [{ status: 400, body: {} }, { status: 404, body: {} }, { status: 302, body: {} }, { status: 200, raw: '<html>' }, { status: 200, raw: '[1,2]' }, { status: 200, raw: 'null' }, { status: 200, raw: '"text"' }]) {
      const h = fake(() => reply);
      expect((await failure(h.client.owners(h.session()))).code, JSON.stringify(reply)).toBe('bad_response');
    }
  });

  it('a network error becomes "HubSpot did not answer", without the address or key', async () => {
    const client = new HubspotClient(async (url) => {
      throw new Error(`connect ECONNREFUSED ${url} ${KEY}`);
    }, async () => {});
    const error = await failure(client.owners(client.session(KEY)));
    expect(error.code).toBe('unavailable');
    expect(error.message).not.toContain(KEY);
    expect(error.message).not.toContain('hubapi');
  });
});

describe('HubSpot client: rate limit (429)', () => {
  it('retries after 1, 2 and 4 seconds, then fails as rate_limited', async () => {
    const h = fake(() => ({ status: 429, body: {} }));
    const error = await failure(h.client.owners(h.session()));
    expect(error.code).toBe('rate_limited');
    expect(h.requests).toHaveLength(4);
    expect(h.waits.filter((w) => w.why === 'rate_limited').map((w) => w.ms)).toEqual([1000, 2000, 4000]);
    expect([...RATE_RETRY_MS]).toEqual([1000, 2000, 4000]);
  });

  it('recovers when the second try is answered', async () => {
    const h = fake((_r, i) => (i === 0 ? { status: 429 } : ok({ results: [{ id: '1' }] })));
    const owners = await h.client.owners(h.session());
    expect(owners).toEqual([{ id: '1' }]);
    expect(h.requests).toHaveLength(2);
    expect(h.waits.filter((w) => w.why === 'rate_limited').map((w) => w.ms)).toEqual([1000]);
  });

  it('the retry sends the same request again', async () => {
    const h = fake((_r, i) => (i === 0 ? { status: 429 } : ok({ results: [] })));
    await h.client.search(h.session(), callsSearch());
    expect(h.requests[1].method).toBe(h.requests[0].method);
    expect(h.requests[1].url.toString()).toBe(h.requests[0].url.toString());
    expect(h.requests[1].body).toEqual(h.requests[0].body);
  });
});

describe('HubSpot client: read only', () => {
  it('a full set of calls only ever uses GET, or POST to /search or /batch/read', async () => {
    const h = fake((r) => {
      if (r.url.pathname.endsWith('/batch/read')) return ok({ results: [] });
      return ok({ results: [] });
    });
    const s = h.session();
    await h.client.health(s);
    await h.client.owners(s);
    await h.client.owners(s, true);
    for (const object of ['calls', 'meetings', 'contacts', 'deals'] as const) {
      await h.client.missingScope(s, object);
      await h.client.search(s, { object, timeProperty: 'createdate', since: new Date(T0), properties: ['createdate'] });
    }
    await h.client.associations(s, 'calls', 'contacts', ['1']);
    await h.client.associations(s, 'deals', 'contacts', ['1']);
    await h.client.pipelines(s);
    expect(h.requests.length).toBe(14);
    for (const r of h.requests) {
      expect(['GET', 'POST']).toContain(r.method);
      if (r.method === 'POST') expect(/\/(search|batch\/read)$/.test(r.url.pathname), r.url.pathname).toBe(true);
    }
    expect(h.requests.some((r) => ['PUT', 'PATCH', 'DELETE'].includes(r.method))).toBe(false);
  });

  it('refuses any other POST before sending', async () => {
    const h = fake(() => ok({}));
    const call = (h.client as unknown as { call: (...a: unknown[]) => Promise<unknown> }).call.bind(h.client) as (s: unknown, m: string, p: string, r: unknown) => Promise<unknown>;
    for (const path of ['/crm/v3/objects/contacts', '/crm/v3/objects/contacts/search/x', '/crm/v3/objects/contacts/batch/create', '/crm/v3/owners']) {
      await expect(call(h.session(), 'POST', path, { body: { properties: { email: 'a@b.test' } } })).rejects.toThrow(/refused a POST/);
    }
    expect(h.requests).toHaveLength(0);
  });
});

describe('HubSpot client: daily usage headers', () => {
  it('reads the daily limit and what is left into session.usage', async () => {
    const h = fake(() => ok({ results: [] }, { 'x-hubspot-ratelimit-daily': '650000', 'x-hubspot-ratelimit-daily-remaining': '649000' }));
    const s = h.session();
    expect(s.usage).toEqual({ limit: null, used: null });
    await h.client.health(s);
    expect(s.usage).toEqual({ limit: 650_000, used: 1000 });
  });

  it('keeps null when the headers are missing or not numbers, and never goes below zero used', async () => {
    const none = fake(() => ok({ results: [] }));
    const s1 = none.session();
    await none.client.health(s1);
    expect(s1.usage).toEqual({ limit: null, used: null });

    const junk = fake(() => ok({ results: [] }, { 'x-hubspot-ratelimit-daily': 'lots', 'x-hubspot-ratelimit-daily-remaining': '12' }));
    const s2 = junk.session();
    await junk.client.health(s2);
    expect(s2.usage).toEqual({ limit: null, used: null });

    const over = fake(() => ok({ results: [] }, { 'x-hubspot-ratelimit-daily': '100', 'x-hubspot-ratelimit-daily-remaining': '500' }));
    const s3 = over.session();
    await over.client.health(s3);
    expect(s3.usage).toEqual({ limit: 100, used: 0 });
  });

  it('still reads the headers of a 429 answer', async () => {
    const h = fake((_r, i) => (i === 0 ? { status: 429, headers: { 'x-hubspot-ratelimit-daily': '1000', 'x-hubspot-ratelimit-daily-remaining': '5' } } : ok({ results: [] })));
    const s = h.session();
    await h.client.health(s);
    expect(s.usage).toEqual({ limit: 1000, used: 995 });
  });

  it('stops at once, without waiting, when the daily allowance is used up', async () => {
    const h = fake(() => ({ status: 429, headers: { 'x-hubspot-ratelimit-daily': '1000', 'x-hubspot-ratelimit-daily-remaining': '0' } }));
    const s = h.session();
    const e = await failure(h.client.health(s));
    expect(e.code).toBe('rate_limited');
    expect(h.requests).toHaveLength(1);
    expect(h.waits.filter((w) => w.why === 'rate_limited')).toEqual([]);
    expect(s.usage).toEqual({ limit: 1000, used: 1000 });
  });

  it('never sends the key outside api.hubapi.com, whatever the path looks like', async () => {
    const h = fake(() => ok({ results: [] }));
    const call = (h.client as unknown as { call: (...a: unknown[]) => Promise<unknown> }).call.bind(h.client);
    for (const path of ['@evil.test/crm/v3/owners', '.evil.test/crm/v3/owners', ':8443/crm/v3/owners']) {
      await expect(call(h.session(), 'GET', path, {}), path).rejects.toThrow(/outside api\.hubapi\.com/);
    }
    expect(h.requests).toHaveLength(0);
  });
});

describe('HubSpot client: pacing and raw answers', () => {
  it('waits (why = pace) between quick requests, longer for searches', async () => {
    const h = fake(() => ok({ results: [] }));
    const s = h.session();
    await h.client.health(s);
    await h.client.health(s);
    await h.client.search(s, callsSearch());
    const pace = h.waits.filter((w) => w.why === 'pace');
    expect(pace.length).toBeGreaterThanOrEqual(1);
    expect(pace.every((w) => w.ms > 0 && w.ms <= 220)).toBe(true);
  });

  it('hands every good answer to onAnswer with its path', async () => {
    const h = fake(() => ok({ results: [] }));
    const got: string[] = [];
    await h.client.health(h.client.session(KEY, (endpoint) => got.push(endpoint)));
    expect(got).toEqual(['/crm/v3/owners']);
  });
});

describe('timeOf and missingScopeIn', () => {
  it('reads ISO and millisecond strings', () => {
    expect(timeOf({ properties: { t: '2026-12-01T00:00:00Z' } }, 't')).toBe(Date.parse('2026-12-01T00:00:00Z'));
    expect(timeOf({ properties: { t: '2026-12-01T00:00:00.000Z' } }, 't')).toBe(T0);
    expect(timeOf({ properties: { t: '1796083200000' } }, 't')).toBe(1_796_083_200_000);
  });

  it('gives null for missing, empty or unreadable values', () => {
    expect(timeOf({}, 't')).toBeNull();
    expect(timeOf({ properties: {} }, 't')).toBeNull();
    expect(timeOf({ properties: { t: '' } }, 't')).toBeNull();
    expect(timeOf({ properties: { t: 'not a date' } }, 't')).toBeNull();
    expect(timeOf({ properties: { t: 5 } }, 't')).toBeNull();
  });

  it('missingScopeIn handles odd input', () => {
    expect(missingScopeIn(null)).toBeNull();
    expect(missingScopeIn('x')).toBeNull();
    expect(missingScopeIn({ errors: [null, 3, { context: null }] })).toBeNull();
    expect(missingScopeIn({ errors: [{ context: { requiredScopes: ['crm.objects.owners.read'] } }] })).toBe('crm.objects.owners.read');
  });
});
