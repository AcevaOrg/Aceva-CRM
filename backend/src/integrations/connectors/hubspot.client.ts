import { Inject, Injectable } from '@nestjs/common';
import { ToolError } from './tool-error';
import { askTool, TOOL_FETCH, type ToolFetch } from './tool-http';

/** HubSpot's API. The paths are kept here only, so a dated version (/crm/objects/2026-03/...) is a one-line change. */
const BASE = 'https://api.hubapi.com';
const OWNERS_PATH = '/crm/v3/owners';
const PIPELINES_PATH = '/crm/v3/pipelines/deals';
const searchPath = (object: HubspotObject) => `/crm/v3/objects/${object}/search`;
const associationsPath = (from: HubspotObject, to: HubspotObject) => `/crm/v4/associations/${from}/${to}/batch/read`;
const batchReadPath = (object: HubspotObject) => `/crm/v3/objects/${object}/batch/read`;

/** The CRM objects Aceva reads. Emails are not read: a Service Key cannot be given an email scope (plan, Appendix A). */
export type HubspotObject = 'calls' | 'meetings' | 'contacts' | 'deals';

/** HubSpot gives at most 200 records per search page and at most 10,000 per search (then the search starts again). */
export const SEARCH_PAGE = 200;
export const SEARCH_CAP = 10_000;
/** A safety stop for one search in one sync; the next sync carries on from the same window. */
export const MAX_SEARCH_RECORDS = 50_000;
const OWNERS_PAGE = 100;
const MAX_OWNER_PAGES = 50;
/** v4 association batch reads: ids per request. */
const ASSOCIATION_BATCH = 100;
/** "Too many requests": tried again after 1, 2 and 4 seconds, then the run fails as rate limited. */
export const RATE_RETRY_MS = [1000, 2000, 4000] as const;
/** HubSpot allows 5 searches a second and 100 other requests in 10 seconds: Aceva stays under both. */
export const SEARCH_GAP_MS = 220;
export const CALL_GAP_MS = 110;
/** A scope name from HubSpot's answer is shown only when it looks like one (never any other text of the answer). */
const SCOPE_NAME = /^[a-z0-9._-]{1,80}$/;

/** Waiting between requests. Tests replace it so no test really waits. */
export const HUBSPOT_WAIT = Symbol('HUBSPOT_WAIT');
export type HubspotWait = (ms: number, why: 'pace' | 'rate_limited') => Promise<void>;
export const realHubspotWait: HubspotWait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

type Json = Record<string, unknown>;

/** What one sync learns besides the records: HubSpot's daily limit, and each raw answer (kept redacted, 30 days). */
export interface HubspotSession {
  key: string;
  usage: { limit: number | null; used: number | null };
  onAnswer?: (endpoint: string, body: unknown) => void;
  /** When the last request was sent (for pacing), by the platform clock. */
  lastAt: number;
}

/** One search: the records changed or made in a time window, oldest first. */
export interface HubspotSearch {
  object: HubspotObject;
  /** The time property to search and sort by, for example hs_timestamp or createdate. */
  timeProperty: string;
  since: Date;
  properties: string[];
  /** Extra filters (HubSpot filter objects), for example an owner or a direction. */
  filters?: Json[];
}

const count = (v: string | null): number | null => (v !== null && /^\d+$/.test(v.trim()) ? Number(v) : null);

/** The key may not read one list (HubSpot answered 403). `scope` is the missing scope's name when HubSpot gave a clean one. */
export class HubspotNotAllowed extends ToolError {
  constructor(readonly scope: string | null) {
    super('bad_key', scope ? `The HubSpot key is not allowed to read this (it needs the scope ${scope})` : 'The HubSpot key is not allowed to read this');
  }
}

/**
 * HubSpot's official REST API, read only (plan docs/PLAN-HUBSPOT.md). The Service Key goes in the Authorization header,
 * from the server only. Every request is a GET, or a POST to a path ending in /search or /batch/read (both only read):
 * nothing in HubSpot is ever created, changed or deleted. Any other POST is refused here before it is sent.
 */
@Injectable()
export class HubspotClient {
  constructor(
    @Inject(TOOL_FETCH) private readonly fetcher: ToolFetch,
    @Inject(HUBSPOT_WAIT) private readonly wait: HubspotWait,
  ) {}

  session(key: string, onAnswer?: HubspotSession['onAnswer']): HubspotSession {
    return { key, usage: { limit: null, used: null }, onAnswer, lastAt: 0 };
  }

  /** "Test connection": the key is accepted (reading owners is the one thing a sync cannot do without). */
  async health(s: HubspotSession): Promise<void> {
    const body = await this.call(s, 'GET', OWNERS_PATH, { query: { limit: 1, archived: 'false' } });
    if (!Array.isArray(body.results)) throw new ToolError('bad_response', 'HubSpot sent an answer Aceva does not understand');
  }

  /** null when the key can read this object, else the missing scope's name (or '' when HubSpot did not name one). */
  async missingScope(s: HubspotSession, object: HubspotObject): Promise<string | null> {
    try {
      await this.call(s, 'POST', searchPath(object), { body: { limit: 1, properties: ['hs_object_id'] } });
      return null;
    } catch (error) {
      if (error instanceof HubspotNotAllowed) return error.scope ?? '';
      throw error;
    }
  }

  /** Every owner: the active ones, or (archived = true) the archived ones. */
  async owners(s: HubspotSession, archived = false): Promise<Json[]> {
    const out: Json[] = [];
    let after: string | null = null;
    for (let page = 0; page < MAX_OWNER_PAGES; page++) {
      const body = await this.call(s, 'GET', OWNERS_PATH, { query: { limit: OWNERS_PAGE, archived: String(archived), ...(after ? { after } : {}) } });
      out.push(...records(body));
      after = nextAfter(body);
      if (!after) break;
    }
    return out;
  }

  /**
   * Records of one object whose time property is on or after `since`, oldest first. HubSpot stops a search at 10,000
   * records: the search then starts again from the last time seen, and records already read are skipped.
   */
  async search(s: HubspotSession, q: HubspotSearch): Promise<Json[]> {
    const seen = new Set<string>();
    const out: Json[] = [];
    let from = q.since.getTime();
    for (;;) {
      let after: string | null = null;
      let inThisSearch = 0;
      let newest = from;
      let added = 0;
      for (;;) {
        const body = await this.call(s, 'POST', searchPath(q.object), {
          body: {
            filterGroups: [{ filters: [{ propertyName: q.timeProperty, operator: 'GTE', value: String(from) }, ...(q.filters ?? [])] }],
            sorts: [{ propertyName: q.timeProperty, direction: 'ASCENDING' }],
            properties: q.properties,
            limit: SEARCH_PAGE,
            ...(after ? { after } : {}),
          },
        });
        const page = records(body);
        for (const r of page) {
          const id = String(r.id ?? '');
          if (!id || seen.has(id)) continue;
          seen.add(id);
          out.push(r);
          added++;
          const t = timeOf(r, q.timeProperty);
          if (t !== null && t > newest) newest = t;
          if (out.length >= MAX_SEARCH_RECORDS) return out;
        }
        inThisSearch += page.length;
        after = nextAfter(body);
        if (!after) return out;
        if (inThisSearch + SEARCH_PAGE > SEARCH_CAP) break; // the next page would pass HubSpot's 10,000
      }
      // Start again from the newest time read. If nothing new came in (more than 10,000 records share one time), stop:
      // the next sync reads the rest.
      if (added === 0 || newest === from) return out;
      from = newest;
    }
  }

  /** Which records of `to` each record of `from` is associated with (for example call id -> contact ids). */
  async associations(s: HubspotSession, from: HubspotObject, to: HubspotObject, ids: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    for (let i = 0; i < ids.length; i += ASSOCIATION_BATCH) {
      const batch = ids.slice(i, i + ASSOCIATION_BATCH);
      const body = await this.call(s, 'POST', associationsPath(from, to), { body: { inputs: batch.map((id) => ({ id })) } });
      for (const r of records(body)) {
        const fromId = String((r.from as Json | undefined)?.id ?? '');
        if (!fromId) continue;
        const toIds = (Array.isArray(r.to) ? r.to : []).map((t) => String((t as Json)?.toObjectId ?? '')).filter((x) => x !== '');
        out.set(fromId, [...(out.get(fromId) ?? []), ...toIds]);
      }
    }
    return out;
  }

  /** Records of one object by id, with only the properties asked for (for example contacts' emails). */
  async batchRead(s: HubspotSession, object: HubspotObject, ids: string[], properties: string[]): Promise<Json[]> {
    const out: Json[] = [];
    const unique = [...new Set(ids)];
    for (let i = 0; i < unique.length; i += ASSOCIATION_BATCH) {
      const body = await this.call(s, 'POST', batchReadPath(object), { body: { inputs: unique.slice(i, i + ASSOCIATION_BATCH).map((id) => ({ id })), properties } });
      out.push(...records(body));
    }
    return out;
  }

  /** The deal pipelines with their stages (for stage and pipeline labels). */
  async pipelines(s: HubspotSession): Promise<Json[]> {
    return records(await this.call(s, 'GET', PIPELINES_PATH, {}));
  }

  private async call(s: HubspotSession, method: 'GET' | 'POST', path: string, request: { query?: Record<string, string | number>; body?: unknown }): Promise<Json> {
    // Read only, by construction: a POST is only ever a search or a batch read.
    if (method === 'POST' && !/\/(search|batch\/read)$/.test(path)) throw new Error(`HubSpot client refused a POST to ${path}`);
    const url = new URL(`${BASE}${path}`);
    // The key only ever goes to HubSpot, whatever a path looks like.
    if (url.origin !== BASE) throw new Error('HubSpot client refused a request outside api.hubapi.com');
    for (const [k, v] of Object.entries(request.query ?? {})) url.searchParams.append(k, String(v));
    for (let attempt = 0; ; attempt++) {
      const gap = path.endsWith('/search') ? SEARCH_GAP_MS : CALL_GAP_MS;
      const since = Date.now() - s.lastAt;
      if (s.lastAt > 0 && since < gap) await this.wait(gap - since, 'pace');
      s.lastAt = Date.now();
      const answer = await askTool(this.fetcher, 'HubSpot', url.toString(), { method, headers: { Authorization: `Bearer ${s.key}` }, body: request.body });
      const limit = count(answer.headers.get('x-hubspot-ratelimit-daily'));
      const left = count(answer.headers.get('x-hubspot-ratelimit-daily-remaining'));
      if (limit !== null) s.usage = { limit, used: left === null ? s.usage.used : Math.max(0, limit - left) };
      if (answer.status === 429) {
        // The daily allowance is used up: waiting seconds cannot help.
        if (attempt < RATE_RETRY_MS.length && left !== 0) {
          await this.wait(RATE_RETRY_MS[attempt], 'rate_limited');
          continue;
        }
        throw new ToolError('rate_limited', "HubSpot's call limit is used up for now");
      }
      if (answer.status === 401) throw new ToolError('bad_key', 'HubSpot did not accept the key');
      if (answer.status === 403) throw new HubspotNotAllowed(missingScopeIn(answer.json));
      if (answer.status >= 500) throw new ToolError('unavailable', 'HubSpot is not working right now');
      if (answer.status < 200 || answer.status >= 300 || answer.json === null || typeof answer.json !== 'object' || Array.isArray(answer.json)) {
        throw new ToolError('bad_response', 'HubSpot sent an answer Aceva does not understand');
      }
      s.onAnswer?.(path, answer.json);
      return answer.json as Json;
    }
  }
}

function records(body: Json): Json[] {
  if (!Array.isArray(body.results)) throw new ToolError('bad_response', 'HubSpot sent an answer Aceva does not understand');
  return body.results.filter((r): r is Json => r !== null && typeof r === 'object' && !Array.isArray(r));
}

function nextAfter(body: Json): string | null {
  const after = ((body.paging as Json | undefined)?.next as Json | undefined)?.after;
  return typeof after === 'string' && after !== '' ? after : typeof after === 'number' ? String(after) : null;
}

/** A record's time property in milliseconds. HubSpot sends times as ISO text or as milliseconds in text. */
export function timeOf(record: Json, property: string): number | null {
  const v = (record.properties as Json | undefined)?.[property];
  if (typeof v !== 'string' || v === '') return null;
  const t = /^\d+$/.test(v) ? Number(v) : Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

/** The first scope name in a 403 answer (errors[].context.requiredGranularScopes / requiredScopes), if it is clean. */
export function missingScopeIn(body: unknown): string | null {
  const errors = (body as Json | null)?.errors;
  if (!Array.isArray(errors)) return null;
  for (const e of errors) {
    const context = (e as Json | null)?.context as Json | undefined;
    for (const key of ['requiredGranularScopes', 'requiredScopes']) {
      const list = context?.[key];
      if (!Array.isArray(list)) continue;
      const found = list.find((x): x is string => typeof x === 'string' && SCOPE_NAME.test(x));
      if (found) return found;
    }
  }
  return null;
}
