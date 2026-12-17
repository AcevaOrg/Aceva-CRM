import { z } from 'zod';
import { auditActorSchema, auditChangeViewSchema } from './audit';
import { empIdSchema } from './events';
import { clockTimeSchema } from './shared';

/**
 * Module 12 contracts: the settings sections (the one list of section keys, kinds and view permissions read by both sides, the
 * schemas of the three stored sections, the read-only security view, the change request with its version check, the history and the
 * error codes).
 *
 * Owner: the Module 12 contracts task. Other tracks read this file; they never edit it. Design: `m12-design.md` sections 3.5, 4.5 and
 * 5.5, as changed by RECONCILIATION B19 (M12's registry and its `409 edit_in_module`, the list in one contracts file), B11 (a section the
 * caller may not view answers 404), B27 (`GET /settings/:section/history` for people with `settings.view`) and C10 (the generic
 * PATCH also refuses the sections M5 and M8 write). The change request and its version check are explained at `settingsPatchRequestSchema`.
 *
 * Names exported here must not clash with another contracts file: every name starts with `Settings` / `settings` / `SETTINGS_`
 * (ledger.ts already exports `financeSettingsSchema` and `FinanceSettingsView`, which are the finance record M9 owns).
 *
 * Who may do what: the Owner and the CTO only view; the Director changes (`settings.manage`). The CTO sees no finance and no sales
 * section. Every change needs a reason and is audited with the old and the new values; there is no second approver for a settings
 * change (the plan names none), so the controls are the Director-only rule, the reason, the audit row and the version check. The
 * alert rules also ask for "confirm again", and a change is told to the Owner and the CTO (a security alert, always mailed).
 *
 * The version of a stored section is the time its row was last saved (`updatedAt`, ISO with milliseconds; no extra column,
 * RECONCILIATION B4), or null while nothing is saved. The screen sends it back exactly as it received it.
 */

// ----------------------------------------------------------------------------------------------------------------- sections

/** The 18 sections of the Settings screen, in the screen's order (`SettingsSectionKey` of the mock). */
export const SETTINGS_SECTION_KEYS = [
  'company',
  'schedule',
  'holidays',
  'leave-types',
  'task-sizes',
  'score-weights',
  'approval-limits',
  'currencies',
  'finance-year',
  'chart-of-accounts',
  'account-roles',
  'tax-slabs',
  'security',
  'alert-rules',
  'sales',
  'sales-tools',
  'retention',
  'backups',
] as const;
export const settingsSectionKeySchema = z.enum(SETTINGS_SECTION_KEYS);
export type SettingsSectionKey = z.infer<typeof settingsSectionKeySchema>;

/**
 * `stored` = the values live in `system_settings` and this module edits them, `linked` = another module owns the values and its own
 * routes change them (a PATCH here answers `409 edit_in_module`), `view` = the values come from code and are shown read only, `deferred`
 * = the module that will own it is not built yet.
 */
export const SETTINGS_SECTION_KINDS = ['stored', 'linked', 'view', 'deferred'] as const;
export const settingsSectionKindSchema = z.enum(SETTINGS_SECTION_KINDS);
export type SettingsSectionKind = z.infer<typeof settingsSectionKindSchema>;

/** The sections this module stores and edits. */
export const SETTINGS_STORED_SECTION_KEYS = ['company', 'alert-rules', 'retention'] as const;
export const settingsStoredSectionKeySchema = z.enum(SETTINGS_STORED_SECTION_KEYS);
export type SettingsStoredSectionKey = z.infer<typeof settingsStoredSectionKeySchema>;

/** Where a section that is not edited here is edited: the owning module, its route (null while deferred) and the screen. */
export const settingsLinkedToSchema = z.strictObject({
  module: z.string().min(1).max(60),
  endpoint: z.string().max(200).nullable(),
  screen: z.string().max(200).nullable(),
});
export type SettingsLinkedTo = z.infer<typeof settingsLinkedToSchema>;

export interface SettingsSectionMeta {
  key: SettingsSectionKey;
  kind: SettingsSectionKind;
  /**
   * Permission keys, any one of which the viewer also needs on top of `settings.view` (finance sections need `finance.view`, so the
   * CTO never sees them). Empty = `settings.view` alone.
   */
  viewPermission: readonly string[];
  linkedTo: SettingsLinkedTo | null;
  /**
   * A starred section: the Director changes it with "confirm again". The plan's stars (approval rules, password and session rules)
   * and the alert rules, because they are what watches the people who may change them (security review, 1 December 2026).
   */
  starred: boolean;
}

/**
 * The one list read by the server (`GET /settings`, the route guards) and by the screen. Labels, groups and descriptions stay in the
 * screen. `linkedTo.endpoint` is the owning module's route; `linkedTo.screen` is where the person goes to change it.
 */
export const SETTINGS_SECTIONS = [
  { key: 'company', kind: 'stored', viewPermission: [], linkedTo: null, starred: false },
  { key: 'schedule', kind: 'linked', viewPermission: [], linkedTo: { module: 'Attendance', endpoint: '/settings/work-schedule', screen: '/settings?section=schedule' }, starred: false },
  { key: 'holidays', kind: 'linked', viewPermission: [], linkedTo: { module: 'Attendance', endpoint: '/holidays', screen: '/settings?section=holidays' }, starred: false },
  { key: 'leave-types', kind: 'linked', viewPermission: [], linkedTo: { module: 'Attendance', endpoint: '/leave/types', screen: '/settings?section=leave-types' }, starred: false },
  { key: 'task-sizes', kind: 'linked', viewPermission: [], linkedTo: { module: 'Tasks', endpoint: '/settings/task-sizes', screen: '/settings?section=task-sizes' }, starred: false },
  { key: 'score-weights', kind: 'linked', viewPermission: [], linkedTo: { module: 'Performance', endpoint: '/settings/score-weights', screen: '/settings?section=score-weights' }, starred: false },
  { key: 'approval-limits', kind: 'linked', viewPermission: ['finance.view'], linkedTo: { module: 'Finance', endpoint: '/settings/finance', screen: '/settings?section=approval-limits' }, starred: true },
  { key: 'currencies', kind: 'linked', viewPermission: ['finance.view'], linkedTo: { module: 'Finance', endpoint: '/exchange-rates', screen: '/settings?section=currencies' }, starred: false },
  { key: 'finance-year', kind: 'linked', viewPermission: ['finance.view'], linkedTo: { module: 'Finance', endpoint: '/settings/finance', screen: '/settings?section=finance-year' }, starred: false },
  { key: 'chart-of-accounts', kind: 'linked', viewPermission: ['finance.view'], linkedTo: { module: 'Finance', endpoint: '/accounts', screen: '/finance/accounts' }, starred: false },
  { key: 'account-roles', kind: 'linked', viewPermission: ['finance.view'], linkedTo: { module: 'Finance', endpoint: '/settings/finance/account-roles', screen: '/settings?section=account-roles' }, starred: true },
  { key: 'tax-slabs', kind: 'linked', viewPermission: ['payroll.view', 'finance.view'], linkedTo: { module: 'Payroll', endpoint: '/settings/tax-slabs', screen: '/settings?section=tax-slabs' }, starred: false },
  { key: 'security', kind: 'view', viewPermission: [], linkedTo: null, starred: true },
  { key: 'alert-rules', kind: 'stored', viewPermission: [], linkedTo: null, starred: true },
  // `sales.all` too: the Owner views every section but does not hold `sales.targets` (the sales-manager duty does)
  { key: 'sales', kind: 'linked', viewPermission: ['sales.targets', 'sales.all'], linkedTo: { module: 'Sales', endpoint: '/settings/modules/sales', screen: '/sales/targets' }, starred: false },
  { key: 'sales-tools', kind: 'linked', viewPermission: ['integrations.view'], linkedTo: { module: 'Integrations', endpoint: '/settings/modules/integrations', screen: '/integrations' }, starred: false },
  { key: 'retention', kind: 'stored', viewPermission: [], linkedTo: null, starred: false },
  { key: 'backups', kind: 'linked', viewPermission: ['backup.view'], linkedTo: { module: 'Backups', endpoint: '/backups/status', screen: '/settings?section=backups' }, starred: false },
] as const satisfies readonly SettingsSectionMeta[];

/** The catalogue entry of a section key; undefined for anything else. */
export function settingsSectionMeta(key: string): SettingsSectionMeta | undefined {
  return (SETTINGS_SECTIONS as readonly SettingsSectionMeta[]).find((s) => s.key === key);
}

/** The permission every settings route needs first. */
export const SETTINGS_VIEW_PERMISSION = 'settings.view';
/** The permission that changes a settings section (the Director). */
export const SETTINGS_MANAGE_PERMISSION = 'settings.manage';

/** May a person with these permissions see the section? `settings.view`, plus any one of the section's own view permissions. */
export function settingsCanViewSection(meta: Pick<SettingsSectionMeta, 'viewPermission'>, permissions: readonly string[]): boolean {
  if (!permissions.includes(SETTINGS_VIEW_PERMISSION)) return false;
  return meta.viewPermission.length === 0 || meta.viewPermission.some((p) => permissions.includes(p));
}

/** The audit action of a change to a stored section: `settings.alert_rules.changed` (hyphens become underscores). */
export function settingsChangedAction(section: string): string {
  return `settings.${section.replace(/-/g, '_')}.changed`;
}

/**
 * The `code` of the settings routes' refusals: 400 `validation_failed` (with `issues`), `below_policy_floor` and `nothing_changed`;
 * 403 `view_only` (the Owner and the CTO on a change) and `step_up_required` (a starred section); 409 `edit_in_module`,
 * `read_only_section` and `version_conflict`. A hidden or unknown section is a plain 404.
 */
export const SETTINGS_ERROR_CODES = [
  'validation_failed',
  'below_policy_floor',
  'nothing_changed',
  'view_only',
  'step_up_required',
  'edit_in_module',
  'read_only_section',
  'version_conflict',
] as const;
export const settingsErrorCodeSchema = z.enum(SETTINGS_ERROR_CODES);
export type SettingsErrorCode = z.infer<typeof settingsErrorCodeSchema>;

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
const NO_MARKUP = { message: 'Remove < and > from the text' };

/** A free text of the company details: trimmed, within the length, one line, no markup (it is printed on invoices and payslips). */
const companyText = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !hasControlCharacter(v), NO_CONTROL)
    .refine((v) => !/[<>]/.test(v), NO_MARKUP);

const isoTime = z.iso.datetime();
const count = z.number().int().min(0);

/**
 * The version of a saved section: its `updatedAt` exactly as the server writes it (ISO 8601, UTC, milliseconds), for example
 * `2026-11-25T09:30:12.480Z`. Where nothing is saved yet the version is null.
 */
export const settingsVersionSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'A version looks like 2026-11-25T09:30:12.480Z')
  .refine((v) => !Number.isNaN(Date.parse(v)) && new Date(Date.parse(v)).toISOString() === v, { message: 'A version is a real time' });
export type SettingsVersion = z.infer<typeof settingsVersionSchema>;

/** Size in bytes of the JSON text of a value, or Infinity when it cannot be written as JSON. */
function jsonBytes(value: unknown): number {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? Infinity : new TextEncoder().encode(text).length;
  } catch {
    return Infinity;
  }
}

// ------------------------------------------------------------------------------------------------------------ stored: company

/*
 * The formats are the server's own (`backend/src/settings-admin/rules/settings-schemas.ts`), so every value it saves and returns
 * passes here. Markup and control, zero-width or direction characters are refused on the way in by the server's body check.
 */
/** A website: a host name, optionally with `http://` or `https://` in front and a path behind. Never a `javascript:` or other scheme. */
const WEBSITE_PATTERN = /^(?:https?:\/\/)?[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}(?:\/[^\s<>"']*)?$/;
/** A bare host name such as `acevatech.com`. */
const DOMAIN_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/;
/** Blank, or text that matches the pattern. */
const optionalPattern = (max: number, pattern: RegExp, message: string) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => v === '' || pattern.test(v), { message });

/**
 * The company details of Settings > Company. Nothing reads them yet: Module 13 prints invoices with the company details of its
 * own billing settings (`/settings/modules/billing`), so they are entered twice until the two are joined. `ntn` is digits and
 * dashes, `phone` digits, spaces, brackets, dashes and a plus. Everything except `legalName` can be blank.
 */
export const settingsCompanyValuesSchema = z.strictObject({
  legalName: companyText(2, 120),
  tradingName: companyText(0, 120),
  ntn: z
    .string()
    .trim()
    .max(20)
    .regex(/^[0-9-]*$/, 'An NTN is digits and dashes, such as 8834521-6'),
  secpNumber: z
    .string()
    .trim()
    .max(30)
    .regex(/^[A-Za-z0-9 /-]*$/, 'A SECP number is letters, digits, spaces, dashes and slashes'),
  address: companyText(0, 300),
  phone: z
    .string()
    .trim()
    .max(30)
    .regex(/^[0-9+() -]*$/, 'A phone number looks like +92 25 4711 200'),
  website: optionalPattern(100, WEBSITE_PATTERN, 'A website looks like acevatech.com'),
  /** Informational: the domain staff addresses use. Nothing is sent from it. */
  emailDomain: optionalPattern(100, DOMAIN_PATTERN, 'A domain looks like acevatech.com'),
  outreachPostalAddress: companyText(0, 300),
});
export type SettingsCompanyValues = z.infer<typeof settingsCompanyValuesSchema>;

/** What the screen shows while nothing is saved (the stored row, once the Director saves, replaces all of it). */
export const SETTINGS_COMPANY_DEFAULTS: SettingsCompanyValues = {
  legalName: 'Aceva (Private) Limited',
  tradingName: 'Aceva',
  ntn: '',
  secpNumber: '',
  address: '',
  phone: '',
  website: 'acevatech.com',
  emailDomain: 'acevatech.com',
  outreachPostalAddress: '',
};

// ------------------------------------------------------------------------------------------------------- stored: alert rules

/**
 * The thresholds of the security alerts: the eight Module 4 fields (the same names and meaning as its schema, with upper limits
 * added). The thresholds of the sales tool alerts are not here: Module 16 owns them (`integrationSettingsSchema`, changed through
 * `/settings/modules/integrations`). `outsideFrom` to `outsideTo` may run over midnight (20:00 to 07:00); equal times mean the rule
 * never matches.
 */
export const settingsAlertRulesValuesSchema = z.strictObject({
  newDevice: z.boolean(),
  newCity: z.boolean(),
  outsideHours: z.boolean(),
  outsideFrom: clockTimeSchema,
  outsideTo: clockTimeSchema,
  largeExportRows: z.number().int().min(1).max(1_000_000),
  salaryViewsPerHour: z.number().int().min(1).max(1000),
  financeAttempts: z.number().int().min(1).max(1000),
});
export type SettingsAlertRulesValues = z.infer<typeof settingsAlertRulesValuesSchema>;

/** The defaults while no row is stored (`ALERT_RULE_DEFAULTS` of Module 4), as the server returns them. */
export const SETTINGS_ALERT_RULES_DEFAULTS: SettingsAlertRulesValues = {
  newDevice: true,
  newCity: true,
  outsideHours: true,
  outsideFrom: '20:00',
  outsideTo: '07:00',
  largeExportRows: 500,
  salaryViewsPerHour: 5,
  financeAttempts: 3,
};

// ----------------------------------------------------------------------------------------------------------- stored: retention

/**
 * The plan's retention floors, in whole years: session and screen records 1, action records 3, finance-linked records 10. A longer time
 * is allowed, a shorter one never. This is a declaration only: no automatic deletion runs, and the audit log is never purged.
 */
export const SETTINGS_RETENTION_FLOORS = { sessionsYears: 1, actionsYears: 3, financeYears: 10 } as const;
export type SettingsRetentionField = keyof typeof SETTINGS_RETENTION_FLOORS;
/** The longest time a retention field accepts (a sanity limit, not a plan rule). */
export const SETTINGS_RETENTION_MAX_YEARS = 100;

const retentionYears = (field: SettingsRetentionField) =>
  z
    .number()
    .int()
    .min(SETTINGS_RETENTION_FLOORS[field], `Keep these records at least ${SETTINGS_RETENTION_FLOORS[field]} year${SETTINGS_RETENTION_FLOORS[field] === 1 ? '' : 's'} (the plan's minimum)`)
    .max(SETTINGS_RETENTION_MAX_YEARS);

/** Modules 14 to 16 add their own retention fields when they are built. */
export const settingsRetentionValuesSchema = z.strictObject({
  sessionsYears: retentionYears('sessionsYears'),
  actionsYears: retentionYears('actionsYears'),
  financeYears: retentionYears('financeYears'),
});
export type SettingsRetentionValues = z.infer<typeof settingsRetentionValuesSchema>;

export const SETTINGS_RETENTION_DEFAULTS: SettingsRetentionValues = { ...SETTINGS_RETENTION_FLOORS };

/**
 * The fields of a (possibly partial) set of retention values that are below the plan's floor. The server uses it to answer
 * `400 below_policy_floor` with the field name before the general validation runs.
 */
export function settingsRetentionFloorProblems(values: Partial<Record<string, unknown>>): Array<{ field: SettingsRetentionField; floor: number }> {
  const problems: Array<{ field: SettingsRetentionField; floor: number }> = [];
  for (const field of Object.keys(SETTINGS_RETENTION_FLOORS) as SettingsRetentionField[]) {
    const value = values[field];
    if (typeof value === 'number' && value < SETTINGS_RETENTION_FLOORS[field]) problems.push({ field, floor: SETTINGS_RETENTION_FLOORS[field] });
  }
  return problems;
}

// --------------------------------------------------------------------------------------------------- stored sections together

/** The complete values of each stored section, as `GET` returns and the server saves them. */
export const SETTINGS_STORED_SCHEMAS = {
  company: settingsCompanyValuesSchema,
  'alert-rules': settingsAlertRulesValuesSchema,
  retention: settingsRetentionValuesSchema,
} as const satisfies Record<SettingsStoredSectionKey, z.ZodType>;

/** What a stored section holds while nothing is saved (version null). */
export const SETTINGS_STORED_DEFAULTS = {
  company: SETTINGS_COMPANY_DEFAULTS,
  'alert-rules': SETTINGS_ALERT_RULES_DEFAULTS,
  retention: SETTINGS_RETENTION_DEFAULTS,
} as const satisfies Record<SettingsStoredSectionKey, Record<string, unknown>>;

/** The password and session rules, read only (`GET /settings/security`). The numbers are the ones the login code really uses. */
export const settingsSecurityViewSchema = z.strictObject({
  minLength: z.number().int().min(1).max(128),
  historyCount: z.number().int().min(0).max(50),
  lockoutAttempts: z.number().int().min(1).max(100),
  idleMinutes: z.number().int().min(1).max(1440),
  financeIdleMinutes: z.number().int().min(1).max(1440),
  maxSessionHours: z.number().int().min(1).max(168),
  resetLinkMinutes: z.number().int().min(1).max(1440),
  /** Who needs two-step login, in words. */
  twoFactor: z.string().min(1).max(300),
});
export type SettingsSecurityView = z.infer<typeof settingsSecurityViewSchema>;

// ------------------------------------------------------------------------------------------------------------------ requests

/** A change needs a reason of 5 to 500 characters, and a new value of at most 8 KB. */
export const SETTINGS_REASON_MIN = 5;
export const SETTINGS_REASON_MAX = 500;
export const SETTINGS_VALUES_MAX_BYTES = 8192;
export const SETTINGS_VALUES_MAX_KEYS = 40;
export const SETTINGS_HISTORY_LIMIT_DEFAULT = 5;
export const SETTINGS_HISTORY_LIMIT_MAX = 50;

/** `:section` in the path: only the shape is checked here. An unknown or hidden section is the service's `404`. */
export const settingsSectionParamsSchema = z.object({ section: z.string().min(1).max(60).regex(/^[a-z][a-z0-9-]*$/, 'A section name looks like alert-rules') });
export type SettingsSectionParams = z.infer<typeof settingsSectionParamsSchema>;

/**
 * `PATCH /settings/:section` (permission `settings.manage`). `value` holds only the fields that change; the server merges them over
 * the stored (or default) values, checks the result with the section's schema and saves it. `version` is the version the person
 * loaded, exactly as `GET` returned it (null when nothing was saved yet): the saved row must still have it, otherwise the answer is
 * `409 version_conflict` with the current version and values (someone else saved first). A section that is not `stored` answers
 * `409 edit_in_module` or `409 read_only_section`.
 */
export const settingsPatchRequestSchema = z.strictObject({
  value: z
    .record(z.string().min(1).max(60), z.unknown())
    .refine((v) => Object.keys(v).length > 0, { message: 'Send at least one value to change' })
    .refine((v) => Object.keys(v).length <= SETTINGS_VALUES_MAX_KEYS, { message: `Send at most ${SETTINGS_VALUES_MAX_KEYS} values` })
    .refine((v) => jsonBytes(v) <= SETTINGS_VALUES_MAX_BYTES, { message: `The new values are larger than ${SETTINGS_VALUES_MAX_BYTES} bytes` }),
  reason: z
    .string()
    .trim()
    .min(SETTINGS_REASON_MIN, `Please give a reason (at least ${SETTINGS_REASON_MIN} characters)`)
    .max(SETTINGS_REASON_MAX)
    .refine((v) => !hasControlCharacter(v), NO_CONTROL),
  version: settingsVersionSchema.nullable(),
});
export type SettingsPatchRequest = z.infer<typeof settingsPatchRequestSchema>;

/** `GET /settings/:section/history`: the newest changes first. */
export const settingsHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(SETTINGS_HISTORY_LIMIT_MAX).default(SETTINGS_HISTORY_LIMIT_DEFAULT),
});
export type SettingsHistoryQuery = z.infer<typeof settingsHistoryQuerySchema>;

// ------------------------------------------------------------------------------------------------------------------ views

/**
 * `GET /settings`: one entry per section the caller may see. `version` and the stamps are null for a section that is not stored, or
 * stored but never saved; where there is a version it is the `updatedAt` text.
 */
export const settingsIndexItemViewSchema = z
  .strictObject({
    section: settingsSectionKeySchema,
    kind: settingsSectionKindSchema,
    starred: z.boolean(),
    canView: z.boolean(),
    canEdit: z.boolean(),
    version: settingsVersionSchema.nullable(),
    updatedAt: isoTime.nullable(),
    updatedBy: empIdSchema.nullable(),
    linkedTo: settingsLinkedToSchema.nullable(),
  })
  .superRefine((v, ctx) => {
    if (v.version !== v.updatedAt) ctx.addIssue({ code: 'custom', path: ['version'], message: 'The version of a saved section is the time it was saved' });
  });
export type SettingsIndexItemView = z.infer<typeof settingsIndexItemViewSchema>;

const recordBase = { starred: z.boolean() };

/**
 * `kind: 'stored'`: the saved values (or the defaults, `version` null and `isDefault` true, when nothing is saved). Also the answer
 * of a successful PATCH. The values must satisfy the section's schema; a field a later module added to the stored row is kept and
 * returned, so other fields are allowed here (a PATCH refuses them).
 */
export const settingsStoredRecordViewSchema = z
  .strictObject({
    ...recordBase,
    section: settingsStoredSectionKeySchema,
    kind: z.literal('stored'),
    values: z.record(z.string(), z.unknown()),
    version: settingsVersionSchema.nullable(),
    isDefault: z.boolean(),
    updatedAt: isoTime.nullable(),
    updatedBy: empIdSchema.nullable(),
    canEdit: z.boolean(),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (v.isDefault !== (v.version === null)) issue('isDefault', 'The defaults have no version and a saved row has one');
    if (v.isDefault && (v.updatedAt !== null || v.updatedBy !== null)) issue('updatedAt', 'Defaults have no change time and no author');
    if (!v.isDefault && v.updatedAt === null) issue('updatedAt', 'A saved row says when it was saved');
    if (v.version !== null && v.updatedAt !== null && v.version !== v.updatedAt) issue('version', 'The version of a saved section is the time it was saved');
    const parsed = SETTINGS_STORED_SCHEMAS[v.section].loose().safeParse(v.values);
    if (!parsed.success) for (const p of parsed.error.issues) ctx.addIssue({ code: 'custom', path: ['values', ...p.path], message: p.message });
  });
export type SettingsStoredRecordView = z.infer<typeof settingsStoredRecordViewSchema>;

/** `kind: 'view'`: the password and session rules, from code, never editable here. */
export const settingsViewRecordViewSchema = z.strictObject({
  ...recordBase,
  section: z.literal('security'),
  kind: z.literal('view'),
  values: settingsSecurityViewSchema,
  canEdit: z.literal(false),
});
export type SettingsViewRecordView = z.infer<typeof settingsViewRecordViewSchema>;

/** `kind: 'linked'` or `'deferred'`: no values, only where to go. */
export const settingsLinkedRecordViewSchema = z.strictObject({
  ...recordBase,
  section: settingsSectionKeySchema,
  kind: z.enum(['linked', 'deferred']),
  linkedTo: settingsLinkedToSchema,
  canEdit: z.literal(false),
});
export type SettingsLinkedRecordView = z.infer<typeof settingsLinkedRecordViewSchema>;

/** `GET /settings/:section`: the three shapes above, told apart by `kind`. */
export const settingsRecordViewSchema = z.union([settingsStoredRecordViewSchema, settingsViewRecordViewSchema, settingsLinkedRecordViewSchema]);
export type SettingsRecordView = z.infer<typeof settingsRecordViewSchema>;

/**
 * One earlier change of a section, from its audit rows. Old and new values are text; secrets never appear. `version` is the version
 * the change created, or null for a change another module wrote (its audit row has none).
 */
export const settingsHistoryItemViewSchema = z.strictObject({
  at: isoTime,
  empId: auditActorSchema,
  reason: z.string().max(SETTINGS_REASON_MAX).nullable(),
  version: settingsVersionSchema.nullable(),
  changes: z.array(auditChangeViewSchema).max(50),
});
export type SettingsHistoryItemView = z.infer<typeof settingsHistoryItemViewSchema>;

/** `GET /settings/:section/history`. */
export const settingsHistoryViewSchema = z.strictObject({
  section: settingsSectionKeySchema,
  items: z.array(settingsHistoryItemViewSchema).max(SETTINGS_HISTORY_LIMIT_MAX),
});
export type SettingsHistoryView = z.infer<typeof settingsHistoryViewSchema>;

// ------------------------------------------------------------------------------------------------------------- error bodies

/** `409 edit_in_module`: the section is edited in the module that owns it. (The framework may add `error`; it is ignored.) */
export const settingsEditInModuleBodySchema = z.object({
  statusCode: z.literal(409),
  code: z.literal('edit_in_module'),
  message: z.string(),
  linkedTo: settingsLinkedToSchema,
});
export type SettingsEditInModuleBody = z.infer<typeof settingsEditInModuleBodySchema>;

/**
 * `409 version_conflict`: someone saved first. The body carries the current version and values so the screen can reload. (The
 * version is null only when no row exists, for example when the screen sent a version for a section that was never saved.)
 */
export const settingsVersionConflictBodySchema = z.object({
  statusCode: z.literal(409),
  code: z.literal('version_conflict'),
  message: z.string(),
  version: settingsVersionSchema.nullable(),
  values: z.record(z.string(), z.unknown()),
});
export type SettingsVersionConflictBody = z.infer<typeof settingsVersionConflictBodySchema>;

/** `400 below_policy_floor`: a retention time is shorter than the plan allows. (The body also lists every problem as `issues`.) */
export const settingsBelowFloorBodySchema = z.object({
  statusCode: z.literal(400),
  code: z.literal('below_policy_floor'),
  message: z.string(),
  field: z.enum(['sessionsYears', 'actionsYears', 'financeYears']),
  floor: count,
});
export type SettingsBelowFloorBody = z.infer<typeof settingsBelowFloorBodySchema>;

/** `400 validation_failed`: every problem of the request or of the merged values, by field. */
export const settingsValidationFailedBodySchema = z.object({
  statusCode: z.literal(400),
  code: z.literal('validation_failed'),
  message: z.string(),
  issues: z.array(z.object({ path: z.string(), code: z.enum(['invalid', 'unknown_key', 'below_policy_floor']), message: z.string() })).min(1),
});
export type SettingsValidationFailedBody = z.infer<typeof settingsValidationFailedBodySchema>;

// ------------------------------------------------------------------------------------------------------------ audit details

/**
 * `settings.<section>.changed`: the old and the new values of the changed fields only (never a secret: a field whose name is secret
 * is only named in `hiddenFields`) and the version the change created. The reason is the audit row's own `reason`.
 */
export const settingsChangedAuditDetailsSchema = z.strictObject({
  before: z.record(z.string(), z.unknown()),
  after: z.record(z.string(), z.unknown()),
  version: settingsVersionSchema,
  hiddenFields: z.array(z.string().min(1).max(60)).max(SETTINGS_VALUES_MAX_KEYS).optional(),
});
export type SettingsChangedAuditDetails = z.infer<typeof settingsChangedAuditDetailsSchema>;
