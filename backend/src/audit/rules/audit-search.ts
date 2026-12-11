/**
 * The filters of `GET /audit` and `GET /audit/export` (Module 12, design 5.1): validation, paging caps, the Pakistan-day range, the
 * escaped free-text pattern, and the SQL-friendly description of a module, a category and the rows a viewer may not see. Pure: no Nest,
 * no Prisma, no database. The service turns the plan into a Prisma query; nothing here builds SQL text.
 *
 * Filters (all optional; an empty text counts as missing; unknown query keys are ignored):
 *   empId        an Emp-ID (`ACV-0003`, any case) or `system` (rows with no actor)
 *   module       one of the thirteen modules of `AUDIT_MODULES`
 *   action       one of the fifteen categories of `AUDIT_CATEGORIES` (create, edit, ..., denied)
 *   rawAction    the stored action name, exactly (`finance.entry.approved`)
 *   recordType, recordId   the record the row is about (`journal_entry`, `JE-2026-0309`)
 *   outcome      `success` or `denied`
 *   from, to     Pakistan days `YYYY-MM-DD`, inclusive; `from` may not be after `to`
 *   q            free text, 1 to 100 characters, matched against the action, the record id, the reason and the actor's Emp-ID
 *   page         whole number from 1 (default 1, at most 10,000); pageSize 1 to 500 (default 100). An export ignores both.
 *
 * LIKE patterns: `%`, `_` and the escape character `\` in anything a person typed (and in every prefix below) are escaped with `\`, so
 * the pattern matches the text literally: the service writes `ILIKE ... ESCAPE '\'`.
 *
 * Module and category in the database (`moduleMatch`, `categoryMatch`) give the same answer as `classifyAudit` for every row the code
 * base writes (a test compares them on all known actions, both outcomes). A category filter cannot see an action that is NOT in the
 * table of `audit-classify.ts`; the source-scan test of that file makes sure there is none.
 */
import { addDays, DAY_PATTERN, pkInstant } from '../../common/pakistan-time';
import {
  AUDIT_CATEGORIES,
  AUDIT_MODULES,
  MODULE_PREFIXES,
  auditRowVisible,
  knownActionsOfCategory,
  type AuditCategory,
  type AuditModule,
  type AuditOutcome,
} from './audit-classify';

export const AUDIT_DEFAULT_PAGE_SIZE = 100;
export const AUDIT_MAX_PAGE_SIZE = 500;
export const AUDIT_MAX_PAGE = 10_000;
export const AUDIT_MAX_TEXT = 100;

/** The validated filters, as they are shown back and written into the `audit.exported` row. */
export interface AuditFilters {
  /** An upper-case Emp-ID, or `system`. */
  empId?: string;
  module?: AuditModule;
  action?: AuditCategory;
  rawAction?: string;
  recordType?: string;
  recordId?: string;
  outcome?: AuditOutcome;
  from?: string;
  to?: string;
  q?: string;
}

export interface AuditSearchIssue {
  field: string;
  message: string;
}

export interface AuditSearchPlan {
  filters: AuditFilters;
  /** The actor filter: an Emp-ID, `system` (no actor), or none. */
  actor: { empId: string } | { system: true } | null;
  /** `occurred_at >= gte AND occurred_at < lt`: the UTC instants of the Pakistan days. */
  range: { gte?: Date; lt?: Date };
  /** `%text%` with `%`, `_` and `\` escaped, or null. */
  textPattern: string | null;
  paging: { page: number; pageSize: number; skip: number; take: number };
}

export type AuditSearchParse = { ok: true; plan: AuditSearchPlan } | { ok: false; issues: AuditSearchIssue[] };

/* ------------------------------------------------------------------ LIKE */

/** Escapes `\`, `%` and `_` so the text matches literally in `LIKE ... ESCAPE '\'`. */
export function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/* ------------------------------------------------------------------ validation */

const EMP_ID = /^ACV-\d{4,}$/;
const RAW_ACTION = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/;
const RECORD_TYPE = /^[a-z][a-z0-9_]{0,59}$/;
/* eslint-disable no-control-regex */
const HAS_CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
/* eslint-enable no-control-regex */

function asText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0].trim() || undefined : undefined;
  if (typeof value !== 'string') return String(value).trim() || undefined;
  return value.trim() || undefined;
}

/** A real calendar day (2026-02-30 is refused). */
function isRealDay(day: string): boolean {
  if (!DAY_PATTERN.test(day)) return false;
  return new Date(`${day}T00:00:00.000Z`).toISOString().slice(0, 10) === day;
}

function wholeNumber(text: string | undefined, min: number, max: number, fallback: number, field: string, issues: AuditSearchIssue[]): number {
  if (text === undefined) return fallback;
  if (!/^\d{1,9}$/.test(text)) {
    issues.push({ field, message: `${field} must be a whole number` });
    return fallback;
  }
  const n = Number(text);
  if (n < min || n > max) {
    issues.push({ field, message: `${field} must be from ${min} to ${max}` });
    return fallback;
  }
  return n;
}

/**
 * Validates the query of a search (`paging: true`, the default) or an export (`paging: false`: page and pageSize are ignored and the
 * plan carries the first page of one row, which an export never uses). Returns every problem at once.
 */
export function parseAuditSearch(raw: Record<string, unknown>, options: { paging?: boolean } = {}): AuditSearchParse {
  const paging = options.paging !== false;
  const issues: AuditSearchIssue[] = [];
  const filters: AuditFilters = {};

  const empIdText = asText(raw.empId);
  if (empIdText !== undefined) {
    const upper = empIdText.toUpperCase();
    if (upper === 'SYSTEM') filters.empId = 'system';
    else if (EMP_ID.test(upper)) filters.empId = upper;
    else issues.push({ field: 'empId', message: 'empId looks like ACV-0003, or system' });
  }

  const moduleText = asText(raw.module);
  if (moduleText !== undefined) {
    if ((AUDIT_MODULES as readonly string[]).includes(moduleText)) filters.module = moduleText as AuditModule;
    else issues.push({ field: 'module', message: `module must be one of ${AUDIT_MODULES.join(', ')}` });
  }

  const actionText = asText(raw.action);
  if (actionText !== undefined) {
    if ((AUDIT_CATEGORIES as readonly string[]).includes(actionText)) filters.action = actionText as AuditCategory;
    else issues.push({ field: 'action', message: `action must be one of ${AUDIT_CATEGORIES.join(', ')}` });
  }

  const rawAction = asText(raw.rawAction);
  if (rawAction !== undefined) {
    if (rawAction.length <= 100 && RAW_ACTION.test(rawAction)) filters.rawAction = rawAction;
    else issues.push({ field: 'rawAction', message: 'rawAction looks like finance.entry.approved' });
  }

  const recordType = asText(raw.recordType);
  if (recordType !== undefined) {
    if (RECORD_TYPE.test(recordType)) filters.recordType = recordType;
    else issues.push({ field: 'recordType', message: 'recordType looks like journal_entry' });
  }

  const recordId = asText(raw.recordId);
  if (recordId !== undefined) {
    if (recordId.length <= 100 && !HAS_CONTROL.test(recordId)) filters.recordId = recordId;
    else issues.push({ field: 'recordId', message: 'recordId must be at most 100 characters of plain text' });
  }

  const outcome = asText(raw.outcome);
  if (outcome !== undefined) {
    if (outcome === 'success' || outcome === 'denied') filters.outcome = outcome;
    else issues.push({ field: 'outcome', message: 'outcome must be success or denied' });
  }

  const from = asText(raw.from);
  const to = asText(raw.to);
  if (from !== undefined) {
    if (isRealDay(from)) filters.from = from;
    else issues.push({ field: 'from', message: 'from must be a day like 2026-11-20' });
  }
  if (to !== undefined) {
    if (isRealDay(to)) filters.to = to;
    else issues.push({ field: 'to', message: 'to must be a day like 2026-11-20' });
  }
  if (filters.from !== undefined && filters.to !== undefined && filters.from > filters.to) {
    issues.push({ field: 'to', message: 'to may not be before from' });
  }

  const qText = asText(raw.q);
  if (qText !== undefined) {
    const clean = qText.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
    if (clean.length === 0) {
      // only control characters: counts as no text
    } else if (clean.length > AUDIT_MAX_TEXT) {
      issues.push({ field: 'q', message: `q may be at most ${AUDIT_MAX_TEXT} characters` });
    } else filters.q = clean;
  }

  let page = 1;
  let pageSize = AUDIT_DEFAULT_PAGE_SIZE;
  if (paging) {
    page = wholeNumber(asText(raw.page), 1, AUDIT_MAX_PAGE, 1, 'page', issues);
    pageSize = wholeNumber(asText(raw.pageSize), 1, AUDIT_MAX_PAGE_SIZE, AUDIT_DEFAULT_PAGE_SIZE, 'pageSize', issues);
  }

  if (issues.length > 0) return { ok: false, issues };

  const range: AuditSearchPlan['range'] = {};
  if (filters.from !== undefined) range.gte = pkInstant(filters.from);
  if (filters.to !== undefined) range.lt = pkInstant(addDays(filters.to, 1));

  return {
    ok: true,
    plan: {
      filters,
      actor: filters.empId === undefined ? null : filters.empId === 'system' ? { system: true } : { empId: filters.empId },
      range,
      textPattern: filters.q === undefined ? null : `%${escapeLike(filters.q)}%`,
      paging: { page, pageSize, skip: (page - 1) * pageSize, take: pageSize },
    },
  };
}

/** The filters whose values are small, closed words (an Emp-ID, a module, an action name, a record type, a day): safe to keep. */
const KEPT_FILTERS = ['empId', 'module', 'action', 'rawAction', 'recordType', 'outcome', 'from', 'to'] as const;

/**
 * The filters as the `audit.exported` row keeps them (flat facts next to `format` and `rows`; the contract
 * `auditExportedDetailsSchema`). The two filters a person can type anything into are NOT kept: the free text (`q`, it can hold a
 * name) and the record number's value (it can be an internal database id, which never goes into audit details). Only the fact that
 * they were used is kept (`textFilter`, `recordIdFilter`).
 */
export function filtersForAudit(filters: AuditFilters): Record<string, string | boolean> {
  const facts: Record<string, string | boolean> = {};
  for (const key of KEPT_FILTERS) {
    const value = filters[key];
    if (value !== undefined) facts[key] = value;
  }
  if (filters.recordId !== undefined) facts.recordIdFilter = true;
  if (filters.q !== undefined) facts.textFilter = true;
  return facts;
}

/* ------------------------------------------------------------------ module, category and visibility as database conditions */

/** `action LIKE ANY(like) AND NOT action LIKE ANY(notLike)`, with the patterns escaped for `ESCAPE '\'`. */
export interface ActionMatch {
  like: string[];
  notLike: string[];
}

const likePrefix = (prefix: string) => `${escapeLike(prefix)}.%`;

/** The LIKE conditions of a module: its prefixes, minus the longer prefixes that belong to another module. `Other` is every action no prefix claims. */
export function moduleMatch(module: AuditModule): ActionMatch {
  if (module === 'Other') return { like: ['%'], notLike: MODULE_PREFIXES.map((r) => likePrefix(r.prefix)) };
  const mine = MODULE_PREFIXES.filter((r) => r.module === module);
  const like = mine.map((r) => likePrefix(r.prefix));
  const notLike = MODULE_PREFIXES.filter((r) => r.module !== module && mine.some((m) => r.prefix.startsWith(`${m.prefix}.`))).map((r) => likePrefix(r.prefix));
  return { like, notLike };
}

/**
 * The conditions of a category. A row has the category when
 *   - `denied`: its outcome is `denied`, or its action is one of `names` (those that are refusals by nature);
 *   - any other category: its outcome is `success` AND (its action is one of `names` OR it matches one of `like`).
 * `like` holds the generic settings change of Module 12 (`settings.<section>.changed`, category edit).
 */
export interface CategoryMatch {
  category: AuditCategory;
  names: string[];
  like: string[];
  outcome: 'success' | 'denied_or_names';
}

export function categoryMatch(category: AuditCategory): CategoryMatch {
  return {
    category,
    names: knownActionsOfCategory(category),
    like: category === 'edit' ? ['settings.%.changed'] : [],
    outcome: category === 'denied' ? 'denied_or_names' : 'success',
  };
}

/**
 * The rows a viewer may not see at all, as groups to exclude (`NOT (group1 OR group2 ...)`): finance rows without `finance.view`,
 * statement rows without `statements.view` or `finance.view`, payroll rows without `payroll.view`, billing rows without `billing.view` and the
 * pay rows of employees (`employee.pay.*`) without `people.view_pay` or `payroll.view`. Same rule as `auditRowVisible`.
 */
export function hiddenMatchesFor(perms: ReadonlySet<string> | readonly string[]): ActionMatch[] {
  const out: ActionMatch[] = [];
  const probes: Array<[AuditModule, string]> = [
    ['Ledger', 'finance.entry.created'],
    ['Statements', 'statements.exported'],
    ['Payroll', 'payroll.run.created'],
    ['Billing', 'billing.invoice.created'],
  ];
  for (const [module, probe] of probes) if (!auditRowVisible(perms, probe)) out.push(moduleMatch(module));
  if (!auditRowVisible(perms, 'employee.pay.updated')) out.push({ like: [likePrefix('employee.pay')], notLike: [] });
  return out;
}
