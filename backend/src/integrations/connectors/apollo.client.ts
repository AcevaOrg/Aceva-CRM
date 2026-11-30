import { Inject, Injectable } from '@nestjs/common';
import { asObjects } from '../rules/apollo-rules';
import { ToolError } from './tool-error';
import { askTool, TOOL_FETCH, type ToolFetch } from './tool-http';

const BASE = 'https://api.apollo.io/api/v1';
const PER_PAGE = 100;
/** A safety stop for one query in one sync (5,000 records); the next sync carries on from the same window. */
const MAX_PAGES = 50;

export type ApolloMessageFilter = 'delivered' | 'bounced' | 'unsubscribed';

/** What one sync learns besides the records: Apollo's rate limit, and each raw answer (to keep, redacted, 30 days). */
export interface ApolloSession {
  key: string;
  usage: { limit: number | null; used: number | null };
  onAnswer?: (endpoint: string, body: unknown) => void;
}

type Json = Record<string, unknown>;

const count = (v: string | null): number | null => (v !== null && /^\d+$/.test(v.trim()) ? Number(v) : null);

/**
 * Apollo's official API, read only (plan section 21). The key goes in the x-api-key header, from the server only. The
 * only POST is contacts/search, which searches: nothing in Apollo is ever created, changed or sent.
 */
@Injectable()
export class ApolloClient {
  constructor(@Inject(TOOL_FETCH) private readonly fetcher: ToolFetch) {}

  session(key: string, onAnswer?: ApolloSession['onAnswer']): ApolloSession {
    return { key, usage: { limit: null, used: null }, onAnswer };
  }

  /** "Test connection": the key is accepted. */
  async health(s: ApolloSession): Promise<void> {
    const body = (await this.call(s, 'auth/health', { method: 'GET' })) as Json;
    if (body?.is_logged_in !== true || body?.healthy === false) throw new ToolError('bad_key', 'Apollo did not accept the key');
  }

  async users(s: ApolloSession): Promise<Json[]> {
    return this.pages(s, 'users/search', 'users', (page) => ({ method: 'GET', query: { page, per_page: PER_PAGE } }));
  }

  /** Emails of the days `from` to `to` (by completion date), with one status filter. */
  async messages(s: ApolloSession, filter: ApolloMessageFilter, from: string, to: string): Promise<Json[]> {
    return this.pages(s, 'emailer_messages/search', 'emailer_messages', (page) => ({
      method: 'GET',
      query: {
        'emailer_message_stats[]': filter,
        emailer_message_date_range_mode: 'completed_at',
        'emailer_message_date_range[min]': from,
        'emailer_message_date_range[max]': to,
        page,
        per_page: PER_PAGE,
      },
    }));
  }

  /** Dialer calls, newest first, back to `since`. null: this key cannot read calls (the emails still sync). */
  async calls(s: ApolloSession, since: Date): Promise<Json[] | null> {
    return this.optional(() =>
      this.pages(
        s,
        'phone_calls/search',
        'phone_calls',
        (page) => ({ method: 'GET', query: { sort_by_field: 'start_time', sort_ascending: 'false', page, per_page: PER_PAGE } }),
        (c) => olderThan(c.start_time, since),
      ),
    );
  }

  /** New contacts, newest first, back to `since`. null: this key cannot read contacts. */
  async contacts(s: ApolloSession, since: Date): Promise<Json[] | null> {
    return this.optional(() =>
      this.pages(
        s,
        'contacts/search',
        'contacts',
        (page) => ({ method: 'POST', body: { sort_by_field: 'contact_created_at', sort_ascending: false, page, per_page: PER_PAGE } }),
        (c) => olderThan(c.created_at, since),
      ),
    );
  }

  private async optional(run: () => Promise<Json[]>): Promise<Json[] | null> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ToolError && error.code === 'bad_response') return null;
      if (error instanceof NotAllowed) return null;
      throw error;
    }
  }

  private async pages(
    s: ApolloSession,
    path: string,
    list: string,
    request: (page: number) => { method: 'GET' | 'POST'; query?: Record<string, string | number>; body?: unknown },
    /** With a newest-first list: stop at the first record older than wanted. */
    stopAt?: (record: Json) => boolean,
  ): Promise<Json[]> {
    const out: Json[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const body = (await this.call(s, path, request(page))) as Json;
      if (!body || !Array.isArray(body[list])) throw new ToolError('bad_response', 'Apollo sent an answer Aceva does not understand');
      const records = asObjects(body[list]);
      for (const r of records) {
        if (stopAt?.(r)) return out;
        out.push(r);
      }
      const totalPages = Number((body.pagination as Json | undefined)?.total_pages);
      if (records.length < PER_PAGE || (Number.isFinite(totalPages) && page >= totalPages)) break;
    }
    return out;
  }

  private async call(s: ApolloSession, path: string, request: { method: 'GET' | 'POST'; query?: Record<string, string | number>; body?: unknown }): Promise<unknown> {
    const url = new URL(`${BASE}/${path}`);
    for (const [k, v] of Object.entries(request.query ?? {})) url.searchParams.append(k, String(v));
    const answer = await askTool(this.fetcher, 'Apollo', url.toString(), { method: request.method, headers: { 'x-api-key': s.key, 'Cache-Control': 'no-cache' }, body: request.body });
    const limit = count(answer.headers.get('x-rate-limit-hourly'));
    const left = count(answer.headers.get('x-hourly-requests-left'));
    if (limit !== null) s.usage = { limit, used: left === null ? s.usage.used : Math.max(0, limit - left) };
    if (answer.status === 401) throw new ToolError('bad_key', 'Apollo did not accept the key');
    if (answer.status === 403) throw new NotAllowed('The Apollo key is not allowed to read this (a master API key is needed)');
    if (answer.status === 429) throw new ToolError('rate_limited', "Apollo's call limit is used up for now");
    if (answer.status === 404) throw new NotAllowed('Apollo does not offer this list to this key');
    if (answer.status >= 500) throw new ToolError('unavailable', 'Apollo is not working right now');
    if (answer.status < 200 || answer.status >= 300 || answer.json === null) throw new ToolError('bad_response', 'Apollo sent an answer Aceva does not understand');
    s.onAnswer?.(path, answer.json);
    return answer.json;
  }
}

/** The key may not read one list. For the lists a sync cannot do without, this is a failed key. */
class NotAllowed extends ToolError {
  constructor(message: string) {
    super('bad_key', message);
  }
}

function olderThan(value: unknown, since: Date): boolean {
  const t = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return !Number.isNaN(t) && t < since.getTime();
}
