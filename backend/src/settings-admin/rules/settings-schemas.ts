/**
 * The values of the three stored settings sections and the body of `PATCH /settings/:section` (Module 12, design 4.5 and 5.5).
 * Pure: no Nest, no Prisma, no database; the only dependency is `zod` and the Module 4 alert-rule schema (one source of truth).
 *
 * Sections:
 *   company      legal name, trading name, NTN, SECP number, address, phone, website, email domain (informational), the postal address
 *                printed in outreach mails. Nothing reads it yet; Module 13 invoices and the payslip header will.
 *   alert-rules  the eight Module 4 fields (taken from `alertRuleSettingsSchema`, so Module 4 and the screen never disagree), with an upper
 *                limit on each. The thresholds of the sales tool alerts are NOT here: Module 16 owns them
 *                (`/settings/modules/integrations`: `failingAlertMinutes`, `creditsAlertBelow`, `bounceLimitPct`), so each value has one place
 *   retention    how long records are kept, in years. The plan floors cannot be lowered: sessions and screens at least 1 year, actions at
 *                least 3, finance-linked records at least 10 (`below_policy_floor`). The fields of Modules 14 to 16 are added by those
 *                modules. The policy is a declaration: no job deletes anything (RECONCILIATION E.13), `audit_log` is never purged.
 *
 * The PATCH body is `{ reason, version, value }` (`value` = the fields to change, merged over the stored values; the design called it
 * `values`): `reason` 5 to 500 characters, `version` the version the person read (0 when nothing is stored yet), `value` a non-empty object
 * of at most 8 KB. A key that is not a field of the section is refused (`unknown_key`); stored keys that the schema does not know (added by
 * a later module) are kept, never dropped.
 *
 * Defaults: while no row exists the screen shows the defaults below. The company defaults carry only what is already public in the code
 * (the name, the trading name, the mail domain); the tax and registration numbers, the address and the phone are left empty for the
 * Director to enter, never invented.
 */
import { z } from 'zod';
import { ALERT_RULE_DEFAULTS, alertRuleSettingsSchema } from '../../activity/rules/alert-rules';
import type { SettingsSectionKey } from './settings-registry';

/** The sections whose values are stored in `system_settings`. */
export type StoredSectionKey = 'company' | 'alert-rules' | 'retention';

export type SettingsValues = Record<string, unknown>;

/* ------------------------------------------------------------------ company */

/* eslint-disable no-control-regex */
const plainLine = (max: number) => z.string().trim().max(max).refine((v) => !/[\u0000-\u001f\u007f-\u009f]/.test(v), 'No line breaks or control characters');
/* eslint-enable no-control-regex */

const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/;

export const COMPANY_FIELDS = {
  legalName: plainLine(120).pipe(z.string().min(2, 'At least 2 characters')),
  tradingName: plainLine(120),
  ntn: z.string().trim().max(20).regex(/^[0-9-]*$/, 'Digits and dashes only'),
  secpNumber: z.string().trim().max(30).regex(/^[A-Za-z0-9 /-]*$/, 'Letters, digits, dashes and slashes only'),
  address: plainLine(300),
  phone: z.string().trim().max(30).regex(/^[0-9+() -]*$/, 'Digits, plus, brackets, spaces and dashes only'),
  website: z.string().trim().max(100).regex(/^$|^(https?:\/\/)?[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}(\/[^\s<>"']*)?$/, 'A web address like acevatech.com'),
  emailDomain: z.string().trim().max(100).refine((v) => v === '' || HOST.test(v), 'A domain like acevatech.com (no @)'),
  outreachPostalAddress: plainLine(300),
} as const;

export const companySectionSchema = z.looseObject(COMPANY_FIELDS);

export const COMPANY_DEFAULTS = {
  legalName: 'Aceva (Private) Limited',
  tradingName: 'Aceva',
  ntn: '',
  secpNumber: '',
  address: '',
  phone: '',
  website: 'acevatech.com',
  emailDomain: 'acevatech.com',
  outreachPostalAddress: '',
} as const;

/* ------------------------------------------------------------------ alert rules */

const baseShape = alertRuleSettingsSchema.shape;

export const ALERT_RULES_FIELDS = {
  newDevice: baseShape.newDevice,
  newCity: baseShape.newCity,
  outsideHours: baseShape.outsideHours,
  outsideFrom: baseShape.outsideFrom,
  outsideTo: baseShape.outsideTo,
  largeExportRows: baseShape.largeExportRows.max(1_000_000, 'At most 1,000,000'),
  salaryViewsPerHour: baseShape.salaryViewsPerHour.max(1000, 'At most 1,000'),
  financeAttempts: baseShape.financeAttempts.max(1000, 'At most 1,000'),
} as const;

export const alertRulesSectionSchema = z.looseObject(ALERT_RULES_FIELDS);

export const ALERT_RULES_DEFAULTS = {
  ...ALERT_RULE_DEFAULTS,
} as const;

/* ------------------------------------------------------------------ retention */

/** The plan's minimum, in years (plan section 17, data retention). Lowering a value below it is refused. */
export const RETENTION_FLOORS = { sessionsYears: 1, actionsYears: 3, financeYears: 10 } as const;
export type RetentionField = keyof typeof RETENTION_FLOORS;

const years = z.number().int('A whole number of years').max(100, 'At most 100 years');

export const RETENTION_FIELDS = { sessionsYears: years, actionsYears: years, financeYears: years } as const;

export interface FloorViolation {
  field: RetentionField;
  floor: number;
  value: number;
}

/** The fields of `values` that are below their floor (a field that is missing or not a number is not judged here). */
export function retentionFloorViolations(values: Record<string, unknown>): FloorViolation[] {
  const out: FloorViolation[] = [];
  for (const field of Object.keys(RETENTION_FLOORS) as RetentionField[]) {
    const value = values[field];
    if (typeof value === 'number' && value < RETENTION_FLOORS[field]) out.push({ field, floor: RETENTION_FLOORS[field], value });
  }
  return out;
}

export const retentionSectionSchema = z.looseObject(RETENTION_FIELDS).superRefine((values, ctx) => {
  for (const v of retentionFloorViolations(values)) {
    ctx.addIssue({
      code: 'custom',
      path: [v.field],
      message: `At least ${v.floor} year${v.floor === 1 ? '' : 's'} (the plan's minimum)`,
      params: { code: 'below_policy_floor', floor: v.floor },
    });
  }
});

export const RETENTION_DEFAULTS = { sessionsYears: 1, actionsYears: 3, financeYears: 10 } as const;

/* ------------------------------------------------------------------ the three together */

export const STORED_SECTION_SCHEMAS = {
  company: companySectionSchema,
  'alert-rules': alertRulesSectionSchema,
  retention: retentionSectionSchema,
} as const;

export const STORED_SECTION_DEFAULTS: Readonly<Record<StoredSectionKey, SettingsValues>> = {
  company: { ...COMPANY_DEFAULTS },
  'alert-rules': { ...ALERT_RULES_DEFAULTS },
  retention: { ...RETENTION_DEFAULTS },
};

/** The names of the fields each section knows. */
export const STORED_SECTION_FIELDS: Readonly<Record<StoredSectionKey, readonly string[]>> = {
  company: Object.keys(COMPANY_FIELDS),
  'alert-rules': Object.keys(ALERT_RULES_FIELDS),
  retention: Object.keys(RETENTION_FIELDS),
};

export function isStoredSectionKey(key: string): key is StoredSectionKey {
  return key === 'company' || key === 'alert-rules' || key === 'retention';
}

/* ------------------------------------------------------------------ the PATCH body */

export const SETTINGS_REASON_MIN = 5;
export const SETTINGS_REASON_MAX = 500;
export const SETTINGS_VALUE_MAX_BYTES = 8192;

export const settingsPatchBodySchema = z.strictObject({
  reason: z.string().trim().min(SETTINGS_REASON_MIN, `Give a reason of at least ${SETTINGS_REASON_MIN} characters`).max(SETTINGS_REASON_MAX, `At most ${SETTINGS_REASON_MAX} characters`),
  version: z.number().int('A whole number').min(0),
  value: z
    .record(z.string(), z.unknown())
    .refine((v) => Object.keys(v).length > 0, 'Nothing to change')
    .refine((v) => JSON.stringify(v).length <= SETTINGS_VALUE_MAX_BYTES, `At most ${SETTINGS_VALUE_MAX_BYTES} bytes`),
});
export type SettingsPatchBody = z.infer<typeof settingsPatchBodySchema>;

/* ------------------------------------------------------------------ merge and validate */

export type SettingsIssueCode = 'invalid' | 'unknown_key' | 'below_policy_floor';

export interface SettingsIssue {
  /** The field, or empty for the whole value. */
  path: string;
  code: SettingsIssueCode;
  message: string;
  floor?: number;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function issuesOf(error: z.ZodError): SettingsIssue[] {
  const out: SettingsIssue[] = [];
  for (const issue of error.issues) {
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) out.push({ path: key, code: 'unknown_key', message: 'This setting does not exist' });
      continue;
    }
    const params = (issue as unknown as { params?: { code?: string; floor?: number } }).params;
    const path = issue.path.map(String).join('.');
    if (issue.code === 'custom' && params?.code === 'below_policy_floor') out.push({ path, code: 'below_policy_floor', message: issue.message, floor: params.floor });
    else out.push({ path, code: 'invalid', message: issue.message });
  }
  return out;
}

/** The stored values on top of the defaults, as the screen shows them. A stored row that is no longer valid gives the defaults (as the readers do). */
export function effectiveValues(section: StoredSectionKey, stored: SettingsValues | null | undefined): SettingsValues {
  const defaults = STORED_SECTION_DEFAULTS[section];
  if (stored === null || stored === undefined || typeof stored !== 'object' || Array.isArray(stored)) return { ...defaults };
  const merged = { ...defaults, ...stored };
  const parsed = STORED_SECTION_SCHEMAS[section].safeParse(merged);
  return parsed.success ? { ...(parsed.data as SettingsValues) } : { ...defaults };
}

export type MergeResult = { ok: true; values: SettingsValues } | { ok: false; issues: SettingsIssue[] };

/**
 * Shallow merge of a patch over the current values, then validation of the whole result. Keys that the section does not have are refused;
 * an array in the patch replaces the stored array; keys of the stored row that the schema does not know are kept. The input is not changed.
 */
export function mergeSection(section: StoredSectionKey, current: SettingsValues, patch: SettingsValues): MergeResult {
  const known = new Set(STORED_SECTION_FIELDS[section]);
  const issues: SettingsIssue[] = [];
  for (const key of Object.keys(patch)) {
    if (FORBIDDEN_KEYS.has(key) || !known.has(key)) issues.push({ path: key, code: 'unknown_key', message: 'This setting does not exist' });
  }
  if (issues.length > 0) return { ok: false, issues };
  const merged: SettingsValues = Object.create(null) as SettingsValues;
  for (const [key, value] of Object.entries(current)) if (!FORBIDDEN_KEYS.has(key)) merged[key] = value;
  for (const [key, value] of Object.entries(patch)) merged[key] = value;
  const parsed = STORED_SECTION_SCHEMAS[section].safeParse(merged);
  if (!parsed.success) return { ok: false, issues: issuesOf(parsed.error) };
  return { ok: true, values: { ...(parsed.data as SettingsValues) } };
}

/** The key as a section key (for callers that hold a `SettingsSectionKey`). */
export function storedSectionOf(key: SettingsSectionKey): StoredSectionKey | null {
  return isStoredSectionKey(key) ? key : null;
}
