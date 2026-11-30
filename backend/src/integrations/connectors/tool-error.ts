/**
 * Why a call to a sales tool failed. The message is written here, by us: it is shown on the health screen and saved on
 * the sync run, so it must never contain a key, a password, a request address or the tool's own answer.
 */
export type ToolErrorCode = 'bad_key' | 'no_credits' | 'rate_limited' | 'unavailable' | 'bad_response' | 'bad_login' | 'unsafe_host';

export class ToolError extends Error {
  constructor(
    readonly code: ToolErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ToolError';
  }
}

/** A safe sentence for any error (an unexpected one is never passed through: it could carry a request address). */
export function safeMessage(error: unknown): string {
  return error instanceof ToolError ? error.message : 'The sync stopped on an unexpected error. The server log has the details';
}
