import { HttpException } from '@nestjs/common';

/**
 * One thing the daily billing run could not do. The run carries on with everything else; BillingDailyService then makes
 * the failure visible (server log, audit log, and a notification to the people who can fix it).
 */
export interface DailyFailure {
  step: 'recurring' | 'reminder' | 'overdue' | 'renewal_alert';
  targetType: string;
  targetId: string;
  /** With the step and the target it names this problem, so it is audited and told once, not on every retry and every day. */
  key: string;
  /** For people, for example "the recurring invoice of Acme for the period starting 2026-11-01". */
  what: string;
  error: unknown;
}

/** What may be stored and shown: a refusal's own words. Any other error's text can hold internals and stays in the server log. */
export function failureText(error: unknown): { code: string; message: string } {
  if (error instanceof HttpException) {
    const body = error.getResponse() as { code?: string; message?: unknown } | string;
    if (typeof body === 'object') return { code: body.code ?? 'refused', message: String(body.message ?? error.message).slice(0, 200) };
    return { code: 'refused', message: body.slice(0, 200) };
  }
  return { code: 'unexpected_error', message: 'An unexpected error (the details are in the server log)' };
}
