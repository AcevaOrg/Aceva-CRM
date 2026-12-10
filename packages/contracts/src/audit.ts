import { z } from 'zod';
import { AUDIT_CHAIN_FAILURE_REASONS, empIdSchema } from './events';
import { daySchema, type Page } from './shared';

/**
 * Module 12 contracts: the audit log (search, record view, redaction-safe detail view, export query, integrity status and checks).
 *
 * Owner: the Module 12 contracts task. Other tracks read this file; they never edit it. Design: `m12-design.md` sections 3.2, 4.1 and
 * 5.1, as changed by RECONCILIATION A.1 and B1 (the chain lives in its own tables `audit_chain` and `audit_integrity_checks`, a
 * service chains new rows every 60 seconds, and `audit_log` itself is not edited), B2 (the `audit.export` permission), B8 (the export
 * goes through the one export recorder), B11 (a normal 403 for people without `audit.view`) and B25 (the CTO reads the integrity
 * status, never the rows).
 *
 * Names exported here must not clash with another contracts file: every name starts with `Audit` / `audit` / `AUDIT_`. The five
 * failure reasons are defined once, in events.ts (`AUDIT_CHAIN_FAILURE_REASONS`, the reasons of the `audit.integrity.checked`
 * event); this file only wraps them in a schema.
 *
 * What the rows may and may not carry: Emp-IDs and record numbers only, never an internal user id; no password, token, secret, CNIC,
 * IBAN, account number or key (`AUDIT_SECRET_KEY_PATTERN`, applied at every depth before details leave the server); no amounts in
 * `summary`. The log is read only: there is no route that writes, edits or deletes a row.
 */

// ----------------------------------------------------------------------------------------------------------------- constants

/** The modules of the search filter. `Other` is any action whose first word the classifier does not know. */
export const AUDIT_MODULES = [
  'Access',
  'People',
  'Tasks',
  'Performance',
  'Attendance',
  'Payroll',
  'Ledger',
  'Statements',
  'Billing',
  'Sales',
  'Integrations',
  'Settings',
  'Other',
] as const;
export const auditModuleSchema = z.enum(AUDIT_MODULES);
export type AuditModuleName = z.infer<typeof auditModuleSchema>;

/** The 14 categories of the screen plus `denied` (a refused attempt, design 4.1). */
export const AUDIT_CATEGORIES = [
  'create',
  'edit',
  'delete',
  'approve',
  'reject',
  'post',
  'reverse',
  'export',
  'permission_change',
  'lock',
  'unlock',
  'close',
  'reopen',
  'reveal',
  'denied',
] as const;
export const auditCategorySchema = z.enum(AUDIT_CATEGORIES);
export type AuditCategory = z.infer<typeof auditCategorySchema>;

/** `audit_log.outcome`. */
export const AUDIT_OUTCOMES = ['success', 'denied'] as const;
export const auditOutcomeSchema = z.enum(AUDIT_OUTCOMES);
export type AuditOutcomeName = z.infer<typeof auditOutcomeSchema>;

/** `never_checked` = no check has run yet (a fresh system), `broken` = the last check found a problem. */
export const AUDIT_INTEGRITY_STATUSES = ['ok', 'broken', 'never_checked'] as const;
export const auditIntegrityStatusSchema = z.enum(AUDIT_INTEGRITY_STATUSES);
export type AuditIntegrityStatus = z.infer<typeof auditIntegrityStatusSchema>;

/** Why a check failed: the five reasons of the `audit.integrity.checked` event (events.ts), nothing else. */
export const auditFailureReasonSchema = z.enum(AUDIT_CHAIN_FAILURE_REASONS);
export type AuditFailureReason = z.infer<typeof auditFailureReasonSchema>;

/** `schedule` = the nightly job, `manual` = someone ran the check by hand. */
export const AUDIT_CHECK_TRIGGERS = ['schedule', 'manual'] as const;
export const auditCheckTriggerSchema = z.enum(AUDIT_CHECK_TRIGGERS);
export type AuditCheckTrigger = z.infer<typeof auditCheckTriggerSchema>;

/** Page size of `GET /audit`: the default and the largest one allowed (more is refused, not cut). */
export const AUDIT_PAGE_SIZE_DEFAULT = 100;
export const AUDIT_PAGE_SIZE_MAX = 500;
/** `GET /audit/export` writes at most this many rows; more answers `400 too_many_rows` ("narrow the dates"). */
export const AUDIT_EXPORT_MAX_ROWS = 20_000;
/** The error codes of the audit routes that are not the generic validation answer. */
export const AUDIT_ERROR_CODES = ['too_many_rows'] as const;
/** Longest search text (`q`), summary, reason and the other free texts of a row. */
export const AUDIT_SEARCH_MAX = 100;
export const AUDIT_SUMMARY_MAX = 500;
export const AUDIT_REASON_MAX = 500;
/** Most field changes one row shows, and the longest old or new value (longer values are cut by the server). */
export const AUDIT_MAX_CHANGES = 50;
export const AUDIT_CHANGE_VALUE_MAX = 1000;
/** The details of one row: at most 32 KB of JSON and 8 levels deep. */
export const AUDIT_DETAILS_MAX_BYTES = 32_768;
export const AUDIT_DETAILS_MAX_DEPTH = 8;
/** The actor of a row the system wrote (a scheduled job, a consumer): `audit_log.actor_id` is null. */
export const AUDIT_SYSTEM_ACTOR = 'system';

/**
 * Keys that never leave the server inside `details`, at any depth. The same pattern the server's redaction pass uses
 * (design 4.1, `redactDetails`), here so the detail view can refuse a payload that still has one.
 */
export const AUDIT_SECRET_KEY_PATTERN = /password|secret|token|totp|otp|cnic|iban|account.?number|api.?key|encrypt/i;

// ------------------------------------------------------------------------------------------------------------ small helpers

/** Control characters, line and paragraph separators, zero-width marks and the characters that flip the writing direction. */
function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f)) return true;
    if (c >= 0x200b && c <= 0x200f) return true;
    if (c === 0x2028 || c === 0x2029 || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff) return true;
  }
  return false;
}
const NO_CONTROL = { message: 'Remove line breaks and other control characters' };

/** A text typed into a search box: trimmed, within the length, no control characters, nothing that looks like markup or a path. */
const plainText = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !hasControlCharacter(v), NO_CONTROL)
    .refine((v) => !/[<>\\]/.test(v) && !v.includes('..'), { message: 'Remove < > \\ and ".." from the text' });

/** Query strings arrive as text; an empty (or blank) value means "not given". */
const queryField = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v), schema.optional());

const isoTime = z.iso.datetime();
const count = z.number().int().min(0);
/** SHA-256 as 64 lower-case hexadecimal characters. */
export const auditHashSchema = z.string().regex(/^[0-9a-f]{64}$/, 'A hash is 64 hexadecimal characters (0 to 9, a to f)');

/** The person behind a row: an Emp-ID, or "system" when no person did it. */
export const auditActorSchema = z.union([empIdSchema, z.literal(AUDIT_SYSTEM_ACTOR)]);

/** `audit_log.action` as stored: lower-case words joined by dots, for example `finance.entry.approved`. */
export const auditRawActionSchema = z
  .string()
  .min(3)
  .max(100)
  .regex(/^[a-z][a-z0-9_.-]*$/, 'An action looks like finance.entry.approved');
/** `audit_log.target_type`, for example `journal_entry`. */
const auditRecordTypeSchema = z
  .string()
  .min(1)
  .max(60)
  .regex(/^[A-Za-z0-9_.-]+$/, 'A record type looks like journal_entry');
/** `audit_log.target_id`: a number, an Emp-ID, a month, a section name or a database id. Plain text. */
const auditRecordIdSchema = plainText(1, 120);

/** The first key, at any depth, that matches `AUDIT_SECRET_KEY_PATTERN` (null when none): the detail view refuses such a payload. */
export function auditFindSecretKey(value: unknown, maxDepth = AUDIT_DETAILS_MAX_DEPTH): string | null {
  const walk = (v: unknown, depth: number): string | null => {
    if (v === null || typeof v !== 'object') return null;
    if (depth > maxDepth) return '(too deep)';
    if (Array.isArray(v)) {
      for (const item of v) {
        const found = walk(item, depth + 1);
        if (found) return found;
      }
      return null;
    }
    for (const [key, item] of Object.entries(v as Record<string, unknown>)) {
      if (AUDIT_SECRET_KEY_PATTERN.test(key)) return key;
      const found = walk(item, depth + 1);
      if (found) return found;
    }
    return null;
  };
  return walk(value, 0);
}

/** Size in bytes of the JSON text of a value (what the size limit counts), or Infinity when it cannot be written as JSON. */
function jsonBytes(value: unknown): number {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? Infinity : new TextEncoder().encode(text).length;
  } catch {
    return Infinity;
  }
}

// ------------------------------------------------------------------------------------------------------------ search request

/** `from` and `to` are Pakistan days, both included. */
function auditRangeReversed(v: { from?: string; to?: string }): boolean {
  return v.from !== undefined && v.to !== undefined && v.from > v.to;
}
const RANGE_REVERSED = { path: ['to'], message: 'The range ends before it starts' };

/**
 * The filters of the search and of the export (design 5.1). Every one is optional; a blank value means "not given".
 * `action` is a category, `rawAction` the exact stored action. `q` matches the action, the record id, the reason and the actor.
 */
const auditFilterShape = {
  empId: queryField(auditActorSchema),
  module: queryField(auditModuleSchema),
  action: queryField(auditCategorySchema),
  rawAction: queryField(auditRawActionSchema),
  recordType: queryField(auditRecordTypeSchema),
  recordId: queryField(auditRecordIdSchema),
  outcome: queryField(auditOutcomeSchema),
  from: queryField(daySchema),
  to: queryField(daySchema),
  q: queryField(plainText(1, AUDIT_SEARCH_MAX)),
};

/** `GET /audit` (permission `audit.view`). Newest first. */
export const auditSearchQuerySchema = z
  .object({
    ...auditFilterShape,
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(AUDIT_PAGE_SIZE_MAX).default(AUDIT_PAGE_SIZE_DEFAULT),
  })
  .refine((v) => !auditRangeReversed(v), RANGE_REVERSED);
export type AuditSearchQuery = z.infer<typeof auditSearchQuerySchema>;

/**
 * `GET /audit/export` (permission `audit.export`, step-up): the same filters, no paging. CSV only (decision D15: no PDF or Excel
 * library). At most `AUDIT_EXPORT_MAX_ROWS` rows.
 */
export const auditExportQuerySchema = z
  .object({ ...auditFilterShape, format: queryField(z.literal('csv')) })
  .refine((v) => !auditRangeReversed(v), RANGE_REVERSED);
export type AuditExportQuery = z.infer<typeof auditExportQuerySchema>;

// ------------------------------------------------------------------------------------------------------------------ views

/** One changed field of a row, from `details.before` and `details.after` (redacted). Values are text, as the screen shows them. */
export const auditChangeViewSchema = z.strictObject({
  field: z.string().min(1).max(120),
  from: z.string().max(AUDIT_CHANGE_VALUE_MAX),
  to: z.string().max(AUDIT_CHANGE_VALUE_MAX),
});
export type AuditChangeView = z.infer<typeof auditChangeViewSchema>;

/**
 * One row of the log as the screen lists it. `seq`, `hash` and `prevHash` are the row's place in the chain: all three are null for a
 * row that is not chained yet (the service chains new rows every 60 seconds), and the row is still listed. A refused attempt has
 * `outcome` and `action` both `denied`. `summary` is one sentence without personal names or amounts.
 */
const auditRecordShape = {
  id: z.uuid(),
  seq: z.number().int().min(1).nullable(),
  /** UTC, ISO 8601. */
  at: isoTime,
  empId: auditActorSchema,
  module: auditModuleSchema,
  action: auditCategorySchema,
  rawAction: auditRawActionSchema,
  outcome: auditOutcomeSchema,
  recordType: auditRecordTypeSchema,
  recordId: z.string().max(200).nullable(),
  summary: z.string().min(1).max(AUDIT_SUMMARY_MAX),
  changes: z.array(auditChangeViewSchema).max(AUDIT_MAX_CHANGES).optional(),
  reason: z.string().max(AUDIT_REASON_MAX).optional(),
  ip: z.string().max(64).optional(),
  requestId: z.string().max(100).optional(),
  hash: auditHashSchema.nullable(),
  prevHash: auditHashSchema.nullable(),
};

/** What is wrong with a row's chain fields and outcome, as `[path, message]` pairs (empty when nothing). */
function auditRecordProblems(row: { seq: number | null; hash: string | null; prevHash: string | null; action: string; outcome: string }): Array<[string, string]> {
  const problems: Array<[string, string]> = [];
  const chained = new Set([row.seq !== null, row.hash !== null, row.prevHash !== null]);
  if (chained.size !== 1) problems.push(['seq', 'seq, hash and prevHash are all set (a chained row) or all null (not chained yet)']);
  if ((row.action === 'denied') !== (row.outcome === 'denied')) problems.push(['outcome', 'A refused attempt has the action denied and the outcome denied']);
  return problems;
}

export const auditRecordViewSchema = z.strictObject(auditRecordShape).superRefine((row, ctx) => {
  for (const [path, message] of auditRecordProblems(row)) ctx.addIssue({ code: 'custom', path: [path], message });
});
export type AuditRecordView = z.infer<typeof auditRecordViewSchema>;

/**
 * The redaction-safe detail of one row: the row plus its `details` JSON and the user agent, after the server removed every key that
 * matches `AUDIT_SECRET_KEY_PATTERN`. The schema refuses a payload that still carries one, or one over the size and depth limits.
 */
export const auditDetailViewSchema = z
  .strictObject({
    ...auditRecordShape,
    details: z.record(z.string(), z.unknown()).nullable(),
    userAgent: z.string().max(300).optional(),
  })
  .superRefine((row, ctx) => {
    for (const [path, message] of auditRecordProblems(row)) ctx.addIssue({ code: 'custom', path: [path], message });
    if (row.details === null) return;
    const secret = auditFindSecretKey(row.details);
    if (secret !== null) ctx.addIssue({ code: 'custom', path: ['details'], message: `The details still carry a secret-looking key (${secret.slice(0, 40)})` });
    else if (jsonBytes(row.details) > AUDIT_DETAILS_MAX_BYTES) ctx.addIssue({ code: 'custom', path: ['details'], message: `The details are larger than ${AUDIT_DETAILS_MAX_BYTES} bytes` });
  });
export type AuditDetailView = z.infer<typeof auditDetailViewSchema>;

/** `GET /audit`: a page, newest first. */
export const auditPageViewSchema = z.strictObject({
  items: z.array(auditRecordViewSchema).max(AUDIT_PAGE_SIZE_MAX),
  total: count,
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(AUDIT_PAGE_SIZE_MAX),
});
export type AuditPageView = Page<AuditRecordView>;

// ------------------------------------------------------------------------------------------------------------- integrity

/**
 * `GET /audit/integrity` (permission `audit.view` or `activity.security`: the CTO sees the status, never the rows). The head is the
 * newest chained row the last check saw: the anchor the next check compares against, and the value kept outside the database
 * (in each backup manifest and in the Owner's daily summary email). `rows` counts the rows the last check read. A check goes on past
 * the first break, so a broken chain also says the newest broken row and how many are broken. `checkAgeHours` and `waitingRows` show
 * a nightly check or a chaining job that has stopped.
 */
export const auditIntegrityViewSchema = z
  .strictObject({
    status: auditIntegrityStatusSchema,
    /** `status !== 'broken'`. */
    ok: z.boolean(),
    checkedAt: isoTime.nullable(),
    rows: count,
    headSeq: count.nullable(),
    headHash: auditHashSchema.nullable(),
    /** The first bad `seq` (set only when the status is `broken`). */
    brokenAt: count.optional(),
    reason: auditFailureReasonSchema.optional(),
    /** The newest bad `seq` and how many are bad: both or neither, only on a broken chain (left out when not known). */
    newestBrokenAt: count.optional(),
    brokenRows: z.number().int().min(1).optional(),
    /** Whole hours since the last check; null when there was none. */
    checkAgeHours: count.nullable(),
    /** Rows of the log that are not linked into the chain yet. */
    waitingRows: count,
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (v.ok !== (v.status !== 'broken')) issue('ok', 'ok is true unless the status is broken');
    if (v.status === 'never_checked') {
      if (v.checkedAt !== null) issue('checkedAt', 'A chain that was never checked has no check time');
      if (v.headSeq !== null || v.headHash !== null) issue('headSeq', 'A chain that was never checked has no head');
    } else if (v.checkedAt === null) issue('checkedAt', 'A checked chain says when');
    if ((v.checkAgeHours === null) !== (v.status === 'never_checked')) issue('checkAgeHours', 'A checked chain says how old the check is, a never-checked one cannot');
    if (v.status === 'broken') {
      if (v.brokenAt === undefined) issue('brokenAt', 'A broken chain says where it broke');
      if (v.reason === undefined) issue('reason', 'A broken chain says why');
      if ((v.newestBrokenAt === undefined) !== (v.brokenRows === undefined)) issue('brokenRows', 'The newest broken row and the count come together');
      if (v.newestBrokenAt !== undefined && v.brokenAt !== undefined && v.newestBrokenAt < v.brokenAt) issue('newestBrokenAt', 'The newest broken row is not before the first one');
    } else {
      if (v.brokenAt !== undefined) issue('brokenAt', 'Only a broken chain has a broken row');
      if (v.reason !== undefined) issue('reason', 'Only a broken chain has a reason');
      if (v.newestBrokenAt !== undefined) issue('newestBrokenAt', 'Only a broken chain has a newest broken row');
      if (v.brokenRows !== undefined) issue('brokenRows', 'Only a broken chain has broken rows');
    }
    if ((v.headSeq === null) !== (v.headHash === null)) issue('headHash', 'The head has a seq and a hash, or neither');
  });
export type AuditIntegrityView = z.infer<typeof auditIntegrityViewSchema>;

/**
 * One row of `audit_integrity_checks` (insert-only): what one run of the check found. The head is stored in every row so the next
 * check can tell a truncated or rewritten chain from a healthy one (`truncated`, `anchor_mismatch`).
 */
export const auditIntegrityCheckViewSchema = z
  .strictObject({
    id: z.uuid(),
    checkedAt: isoTime,
    trigger: auditCheckTriggerSchema,
    ok: z.boolean(),
    rows: count,
    headSeq: count.nullable(),
    headHash: auditHashSchema.nullable(),
    brokenAtSeq: count.nullable(),
    reason: auditFailureReasonSchema.nullable(),
    durationMs: count,
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (v.ok && (v.brokenAtSeq !== null || v.reason !== null)) issue('reason', 'A check that passed has no broken row and no reason');
    if (!v.ok && (v.brokenAtSeq === null || v.reason === null)) issue('reason', 'A check that failed says where and why');
    if ((v.headSeq === null) !== (v.headHash === null)) issue('headHash', 'The head has a seq and a hash, or neither');
  });
export type AuditIntegrityCheckView = z.infer<typeof auditIntegrityCheckViewSchema>;

// ------------------------------------------------------------------------------------------------------------ audit details

/*
 * The `details` of the audit rows this module writes about itself: counts and filters only, never an audit row's content and never an
 * amount. The objects are strict, so a field that is not listed is refused instead of being dropped silently.
 */

/**
 * `audit.exported`: the format, how many rows left in the file and the closed filters that chose them, as flat facts (the shared
 * export recorder writes only flat facts). The free-text search and the value of the record-number filter are NOT kept (a person can
 * type a name, or an internal database id, into them): only the flags `textFilter` and `recordIdFilter` say they were used. The days
 * are also the row's target (`2026-10-01..2026-10-31`, an open end is `all`).
 */
export const auditExportedDetailsSchema = z.strictObject({
  format: z.literal('csv'),
  rows: z.number().int().min(0).max(AUDIT_EXPORT_MAX_ROWS),
  empId: auditActorSchema.optional(),
  module: auditModuleSchema.optional(),
  action: auditCategorySchema.optional(),
  /** As the server's filter accepts it (any lower-case action name; one that matches no row gives an empty file). */
  rawAction: z.string().min(1).max(100).regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/).optional(),
  recordType: auditRecordTypeSchema.optional(),
  outcome: auditOutcomeSchema.optional(),
  from: daySchema.optional(),
  to: daySchema.optional(),
  recordIdFilter: z.literal(true).optional(),
  textFilter: z.literal(true).optional(),
});
export type AuditExportedDetails = z.infer<typeof auditExportedDetailsSchema>;
