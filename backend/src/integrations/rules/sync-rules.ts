import { INTEGRATION_KEY_ROTATION_DAYS, INTEGRATION_RETRY_MINUTES, isApolloTool, type IntegrationRunResult, type IntegrationStatus } from '@aceva/contracts';

/** Module 16: when to sync again, and what a connection looks like. Pure: no database, no network. */

const MINUTE = 60_000;

export interface AfterRun {
  /** Failed tries in a row (0 after a success). */
  attempt: number;
  result: Extract<IntegrationRunResult, 'ok' | 'retrying' | 'failed'>;
  nextSyncAt: Date;
  /** The retries after 1, 5 and 15 minutes have just run out: tell the CTO (once per failing spell). */
  retriesRanOut: boolean;
}

/**
 * "If a tool does not answer or the key stops working, the job tries again after 1, 5 and 15 minutes. After that the CTO
 * is alerted." After the retries it keeps trying at the normal interval, so the missing hours are filled in by the next
 * successful sync.
 */
export function afterRun(ok: boolean, previousAttempt: number, now: Date, everyMin: number): AfterRun {
  const normal = new Date(now.getTime() + everyMin * MINUTE);
  if (ok) return { attempt: 0, result: 'ok', nextSyncAt: normal, retriesRanOut: false };
  const attempt = previousAttempt + 1;
  const wait = INTEGRATION_RETRY_MINUTES[attempt - 1];
  if (wait !== undefined) return { attempt, result: 'retrying', nextSyncAt: new Date(now.getTime() + wait * MINUTE), retriesRanOut: false };
  return { attempt, result: 'failed', nextSyncAt: normal, retriesRanOut: attempt === INTEGRATION_RETRY_MINUTES.length + 1 };
}

export interface ConnectionState {
  /** A key is saved (mailboxes: at least one mailbox is saved). */
  configured: boolean;
  enabled: boolean;
  paused: boolean;
  failingSince: Date | null;
}

export function statusOf(c: ConnectionState): IntegrationStatus {
  if (!c.configured) return 'not_connected';
  if (!c.enabled) return 'off';
  if (c.paused) return 'paused';
  return c.failingSince ? 'failing' : 'working';
}

/** The keys that are changed every 3 months: every Apollo account's master key, and the HubSpot Service Key. */
export function rotatesKey(tool: string): boolean {
  return tool === 'hubspot' || isApolloTool(tool);
}

/** The Apollo master key "is changed every 3 months". */
export function keyRotationDueAt(keySetAt: Date): Date {
  return new Date(keySetAt.getTime() + INTEGRATION_KEY_ROTATION_DAYS * 24 * 60 * MINUTE);
}
