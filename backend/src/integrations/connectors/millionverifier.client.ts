import { Inject, Injectable } from '@nestjs/common';
import type { SalesEmailCheck } from '@aceva/contracts';
import { ToolError } from './tool-error';
import { askTool, TOOL_FETCH, type ToolFetch } from './tool-http';

const BASE = 'https://api.millionverifier.com/api/v3';
/** Seconds MillionVerifier may take to check one address (its allowed range is 2 to 60). */
const CHECK_SECONDS = 20;

export type CheckResult = Exclude<SalesEmailCheck, 'unchecked'>;

/**
 * MillionVerifier's results, kept as they are (help.millionverifier.com, "Email verification results"): ok (the address
 * exists) is "good"; invalid (does not exist) and disposable (a temporary-address provider) are "bad"; catch_all (the
 * server accepts all mail) and unknown (could not be determined now) are "risky" and are not charged. Aceva never turns
 * a risky result into invalid: the salesperson sees the result and decides. Its "error" result is no answer at all.
 */
const RESULTS: Record<string, CheckResult> = {
  ok: 'valid',
  catch_all: 'catch_all',
  unknown: 'unknown',
  invalid: 'invalid',
  disposable: 'disposable',
};

export interface MillionVerifierCheck {
  result: CheckResult;
  /** Credits left after this check, when the answer says. */
  creditsLeft: number | null;
}

type Json = Record<string, unknown>;

const credits = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null);

/**
 * MillionVerifier's API (plan section 21: "the only thing it sends out is lists to MillionVerifier for checking"). It
 * takes the key in the address, so no address is ever logged or put into an error.
 */
@Injectable()
export class MillionVerifierClient {
  constructor(@Inject(TOOL_FETCH) private readonly fetcher: ToolFetch) {}

  /** The credits left on the account (also "Test connection": it costs nothing). */
  async credits(key: string, onAnswer?: (endpoint: string, body: unknown) => void): Promise<number> {
    const url = new URL(`${BASE}/credits`);
    url.searchParams.set('api', key);
    const body = await this.call(url, 10_000);
    const left = credits(body.credits);
    if (left === null) throw new ToolError('bad_response', 'MillionVerifier did not say how many credits are left');
    onAnswer?.('credits', { credits: left });
    return left;
  }

  /** Checks one address (1 credit). */
  async check(key: string, email: string): Promise<MillionVerifierCheck> {
    const url = new URL(`${BASE}/`);
    url.searchParams.set('api', key);
    url.searchParams.set('email', email);
    url.searchParams.set('timeout', String(CHECK_SECONDS));
    const body = await this.call(url, (CHECK_SECONDS + 5) * 1000);
    const result = typeof body.result === 'string' ? RESULTS[body.result] : undefined;
    if (!result) throw new ToolError('bad_response', 'MillionVerifier could not check this address');
    return { result, creditsLeft: credits(body.credits) };
  }

  private async call(url: URL, timeoutMs: number): Promise<Json> {
    const answer = await askTool(this.fetcher, 'MillionVerifier', url.toString(), { timeoutMs });
    if (answer.status === 401 || answer.status === 403) throw new ToolError('bad_key', 'MillionVerifier did not accept the key');
    if (answer.status === 429) throw new ToolError('rate_limited', "MillionVerifier's call limit is used up for now");
    if (answer.status >= 500) throw new ToolError('unavailable', 'MillionVerifier is not working right now');
    const body = answer.json as Json | null;
    if (!body || typeof body !== 'object') throw new ToolError('bad_response', 'MillionVerifier sent an answer Aceva does not understand');
    const error = typeof body.error === 'string' ? body.error.toLowerCase() : '';
    if (error) {
      if (/credit/.test(error)) throw new ToolError('no_credits', 'MillionVerifier has no credits left');
      if (/api ?key|apikey|api_key|unauthori[sz]ed/.test(error)) throw new ToolError('bad_key', 'MillionVerifier did not accept the key');
      if (/ip address|blocked/.test(error)) throw new ToolError('bad_key', 'MillionVerifier does not allow calls from this server');
      throw new ToolError('bad_response', 'MillionVerifier answered with an error');
    }
    if (answer.status < 200 || answer.status >= 300) throw new ToolError('bad_response', 'MillionVerifier sent an answer Aceva does not understand');
    return body;
  }
}
