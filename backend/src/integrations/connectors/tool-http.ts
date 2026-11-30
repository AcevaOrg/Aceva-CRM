import { ToolError } from './tool-error';

/** The HTTP function the tool clients use. Tests replace it with saved sample answers: no real tool is ever called. */
export const TOOL_FETCH = Symbol('TOOL_FETCH');
export type ToolFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal; redirect: 'error' }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

export const TOOL_TIMEOUT_MS = 30_000;
export const MAX_ANSWER_BYTES = 5_000_000;

const tooLarge = () => new ToolError('bad_response', 'The tool sent an answer that is too large');

/** Reads an answer and stops as soon as it is larger than any real one, instead of after holding all of it. */
export async function readCapped(body: AsyncIterable<Uint8Array> | null, max = MAX_ANSWER_BYTES): Promise<string> {
  if (!body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > max) throw tooLarge(); // leaving the loop cancels the download
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The real HTTP function: the platform's fetch, with the answer read under the size limit. */
export const realToolFetch: ToolFetch = async (url, init) => {
  const response = await fetch(url, init);
  return { status: response.status, headers: response.headers, text: () => readCapped(response.body as AsyncIterable<Uint8Array> | null) };
};

export interface ToolAnswer {
  status: number;
  headers: { get(name: string): string | null };
  /** Parsed JSON, or null when the answer was not JSON. */
  json: unknown;
}

/**
 * One request to a tool. Redirects are refused (a key must never follow one), a slow tool is given up on, and a network
 * error becomes a ToolError with our own words: the original error can contain the address, and for MillionVerifier the
 * address contains the key.
 */
export async function askTool(
  fetcher: ToolFetch,
  toolName: string,
  url: string,
  request: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: unknown; timeoutMs?: number } = {},
): Promise<ToolAnswer> {
  let status: number;
  let headers: ToolAnswer['headers'];
  let body: string;
  try {
    const response = await fetcher(url, {
      method: request.method ?? 'GET',
      headers: { Accept: 'application/json', ...(request.body === undefined ? {} : { 'Content-Type': 'application/json' }), ...request.headers },
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      signal: AbortSignal.timeout(request.timeoutMs ?? TOOL_TIMEOUT_MS),
      redirect: 'error',
    });
    status = response.status;
    headers = response.headers;
    body = await response.text();
  } catch (error) {
    if (error instanceof ToolError) throw error;
    throw new ToolError('unavailable', `${toolName} did not answer`);
  }
  if (body.length > MAX_ANSWER_BYTES) throw tooLarge();
  let json: unknown = null;
  try {
    json = JSON.parse(body);
  } catch {
    json = null;
  }
  return { status, headers, json };
}
