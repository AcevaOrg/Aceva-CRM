/**
 * Dedupe keys of the notification rows and mails (Module 12, design 6.4). Pure, no Nest and no database.
 *
 * `notifications.dedupe_key` is unique per recipient. A notice is written with INSERT ... ON CONFLICT DO NOTHING (and its email
 * delivery row only with it), so a replayed or redelivered event creates nothing a second time. The key is made of things that do not
 * change when the event is delivered again:
 *
 *   event notice:     <event id>:<recipient Emp-ID>:<notification type>      0b1c...:ACV-0003:approval_waiting
 *   business notice:  <business prefix>:<recipient Emp-ID>                    scorecard.drafts:2026-10:ACV-0003
 *                                                                              audit.chain:57:900:2:ACV-0001
 *                                                                              ledger.import:0b1c3a5277f4:ACV-0003
 *   daily summary:    summary:<recipient Emp-ID>:<Pakistan day>               summary:ACV-0003:2026-11-24
 *
 * A mapper cannot know the recipients (a service resolves them later), so it writes a TEMPLATE with the token `{emp}`; the
 * service turns it into one key per recipient with `resolveDedupeKey`.
 */
import type { NotificationType } from '@aceva/contracts';

export const EMP_TOKEN = '{emp}';

/** An Emp-ID as people see it. */
const EMP_ID = /^ACV-\d{4,}$/;
/** What an event id may look like in a key (a UUID, or a shorter test id). */
const KEY_PART = /^[A-Za-z0-9._-]{1,64}$/;

export const MAX_DEDUPE_KEY_LENGTH = 200;

/** The template of a notice made by one event: "<event id>:{emp}:<type>". */
export function eventKeyTemplate(eventId: string, type: NotificationType): string {
  if (!KEY_PART.test(eventId)) throw new RangeError('The event id cannot be used in a dedupe key');
  return `${eventId}:${EMP_TOKEN}:${type}`;
}

/**
 * The template of a notice that is one per person for a business fact, whatever event announced it: "<prefix>:{emp}".
 * The prefix may use letters, digits, dots, colons, dashes and underscores.
 */
export function businessKeyTemplate(prefix: string): string {
  if (!/^[A-Za-z0-9._:-]{1,120}$/.test(prefix)) throw new RangeError('The prefix cannot be used in a dedupe key');
  return `${prefix}:${EMP_TOKEN}`;
}

/** One reviewer gets one "scorecards are waiting" notice per month, however many drafts the job made. */
export function scorecardDraftsPrefix(month: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError('Not a month in the form YYYY-MM');
  return `scorecard.drafts:${month}`;
}

/**
 * One alert per distinct state of a break of the audit chain, not one per nightly check: the first bad row, the newest bad row and how
 * many are bad. A later change anywhere in the log moves the newest one or the count, so it is a new alert; an unchanged break is not.
 */
export function auditChainPrefix(brokenAtSeq: number, newestBrokenAtSeq: number = brokenAtSeq, brokenRows = 1): string {
  if (!Number.isInteger(brokenAtSeq) || brokenAtSeq < 0) throw new RangeError('The broken row number must be a whole number');
  if (!Number.isInteger(newestBrokenAtSeq) || newestBrokenAtSeq < brokenAtSeq) throw new RangeError('The newest broken row number must be a whole number, not before the first one');
  if (!Number.isInteger(brokenRows) || brokenRows < 1) throw new RangeError('The number of broken rows must be a whole number from 1');
  return `audit.chain:${brokenAtSeq}:${newestBrokenAtSeq}:${brokenRows}`;
}

/** The key of a person's daily summary on a Pakistan day. */
export function summaryKey(empId: string, day: string): string {
  if (!EMP_ID.test(empId)) throw new RangeError('Not an Emp-ID');
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(day)) throw new RangeError('Not a day in the form YYYY-MM-DD');
  return `summary:${empId}:${day}`;
}

/** The key of one recipient: the template with the token replaced by the Emp-ID. */
export function resolveDedupeKey(template: string, empId: string): string {
  if (!EMP_ID.test(empId)) throw new RangeError('Not an Emp-ID');
  if (!template.includes(EMP_TOKEN)) throw new RangeError('The dedupe template has no recipient token');
  return template.split(EMP_TOKEN).join(empId);
}

/** A key fits the column: printable text without spaces, at most 200 characters. */
export function isValidDedupeKey(key: unknown): key is string {
  return typeof key === 'string' && key.length > 0 && key.length <= MAX_DEDUPE_KEY_LENGTH && /^[A-Za-z0-9._:-]+$/.test(key);
}

export interface KeyedRow {
  key: string;
}

export interface InsertPlan<T extends KeyedRow> {
  /** Rows to write: the first row of every key that is not stored yet. */
  insert: T[];
  /** Rows left out: a key already stored, or a repeat of a key earlier in the same batch. */
  duplicates: T[];
}

/**
 * What a consumer would write for a batch, given the keys that are already stored. The database does the same with ON CONFLICT DO NOTHING;
 * this is the plain version used by tests and for a batch that lists the same person twice.
 */
export function planInserts<T extends KeyedRow>(rows: readonly T[], existingKeys: ReadonlySet<string>): InsertPlan<T> {
  const seen = new Set<string>(existingKeys);
  const insert: T[] = [];
  const duplicates: T[] = [];
  for (const row of rows) {
    if (seen.has(row.key)) {
      duplicates.push(row);
    } else {
      seen.add(row.key);
      insert.push(row);
    }
  }
  return { insert, duplicates };
}
