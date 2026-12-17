/**
 * The settings sections of the Settings screen and who may see and change each (Module 12, design 5.5; RECONCILIATION A.8, B19, B27).
 * Pure: no Nest, no Prisma, no database. The 18 keys are the 18 of `SettingsSectionKey` in frontend/src/features/system/types.ts (a test
 * reads that file and compares keys, labels, groups, view permissions and stars).
 *
 * Kinds:
 *   stored    the value lives in `system_settings` and is changed by `PATCH /settings/:section`: company, alert-rules, retention
 *   view      read-only values taken from code (the password and session rules): `security`
 *   linked    the value lives in the module that owns it (holidays and work schedule in M7, task sizes in M5, score weights in M6,
 *             tax slabs in M8, finance settings, exchange rates and chart of accounts in M9, backups in M12 B, sales targets and
 *             rules in M15, the sales tool thresholds in M16); here it is only named, with where to go
 *   deferred  a module that is not built yet (none today)
 *
 * Who sees a section (RECONCILIATION A.8): a caller needs `settings.view` AND, for a gated section, one of the section's own view
 * permissions. Finance sections need `finance.view` (the tax slabs `payroll.view` or `finance.view`), the sales section `sales.targets` or `sales.all`
 * (the Owner holds the second, the Director both),
 * the sales tools `integrations.view`, backups `backup.view`. So the CTO (who holds `settings.view`) does not see the finance sections
 * or the sales targets. `GET /settings/:section` answers 404, never 403, for a caller without `settings.view`, for an unknown section
 * and for a gated section the caller may not view; the answer for "may I change it" is `decideEdit` (404, then 403 view-only, then
 * 409 for a section that is not stored here).
 *
 * `starred` = the section asks for "confirm again" (password and code) from the Director (frontend `protected`): approval limits, the
 * password and session rules and the alert rules. The alert rules are the one stored section with a star: they decide what the Owner and
 * the CTO are warned about, the Director's own account included, so an open session alone must not switch them off, and
 * `SettingsAdminService.patch` tells the Owner and the CTO of every change (`alert-rules-notice.ts`).
 *
 * Signatures chosen where the design left them open: a section object carries `viewPermission` as a list meaning "any of" (an empty
 * list = only `settings.view`); `linkedTo` holds the owning module, its endpoints and the screen where the person goes.
 */

/** The 18 section keys, in the order of the screen. */
export const SETTINGS_SECTION_KEYS = [
  'company', 'schedule', 'holidays', 'leave-types', 'task-sizes', 'score-weights', 'approval-limits', 'currencies', 'finance-year',
  'chart-of-accounts', 'account-roles', 'tax-slabs', 'security', 'alert-rules', 'retention', 'backups', 'sales', 'sales-tools',
] as const;
export type SettingsSectionKey = (typeof SETTINGS_SECTION_KEYS)[number];

export type SettingsSectionKind = 'stored' | 'linked' | 'view' | 'deferred';

export type SettingsSectionGroup = 'Company' | 'Work and performance' | 'Finance' | 'Security and records' | 'Sales';

/** Where a linked or deferred section lives. */
export interface SettingsLinkedTo {
  /** The module that owns it ("M7"). */
  module: string;
  /** The API routes of the owner, without `/api/v1` (informational: the screen's live panel calls them). */
  endpoints: string[];
  /** The screen where the person goes. */
  screen: string;
}

export interface SettingsSection {
  key: SettingsSectionKey;
  label: string;
  group: SettingsSectionGroup;
  kind: SettingsSectionKind;
  /** Any ONE of these permissions is needed on top of `settings.view`; empty means `settings.view` alone. */
  viewPermission: readonly string[];
  /** Asks for "confirm again" from the Director (frontend `protected`). */
  starred: boolean;
  linkedTo?: SettingsLinkedTo;
}

const settingsScreen = (key: string) => `/settings?section=${key}`;

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  { key: 'company', label: 'Company details', group: 'Company', kind: 'stored', viewPermission: [], starred: false },
  {
    key: 'schedule', label: 'Working days and hours', group: 'Company', kind: 'linked', viewPermission: [], starred: false,
    linkedTo: { module: 'M7', endpoints: ['/settings/work-schedule', '/settings/office-networks'], screen: settingsScreen('schedule') },
  },
  { key: 'holidays', label: 'Holiday calendar', group: 'Company', kind: 'linked', viewPermission: [], starred: false, linkedTo: { module: 'M7', endpoints: ['/holidays'], screen: settingsScreen('holidays') } },
  {
    key: 'leave-types', label: 'Leave types', group: 'Company', kind: 'linked', viewPermission: [], starred: false,
    linkedTo: { module: 'M7', endpoints: ['/leave/types', '/settings/leave-entitlements'], screen: settingsScreen('leave-types') },
  },
  {
    key: 'task-sizes', label: 'Task sizes and deadlines', group: 'Work and performance', kind: 'linked', viewPermission: [], starred: false,
    linkedTo: { module: 'M5', endpoints: ['/settings/task-sizes'], screen: settingsScreen('task-sizes') },
  },
  {
    key: 'score-weights', label: 'Score weights', group: 'Work and performance', kind: 'linked', viewPermission: [], starred: false,
    linkedTo: { module: 'M6', endpoints: ['/settings/score-weights'], screen: settingsScreen('score-weights') },
  },
  {
    key: 'approval-limits', label: 'Approval rules', group: 'Finance', kind: 'linked', viewPermission: ['finance.view'], starred: true,
    linkedTo: { module: 'M9', endpoints: ['/settings/finance'], screen: settingsScreen('approval-limits') },
  },
  {
    key: 'currencies', label: 'Currencies and exchange rates', group: 'Finance', kind: 'linked', viewPermission: ['finance.view'], starred: false,
    linkedTo: { module: 'M9', endpoints: ['/exchange-rates'], screen: settingsScreen('currencies') },
  },
  {
    key: 'finance-year', label: 'Finance year', group: 'Finance', kind: 'linked', viewPermission: ['finance.view'], starred: false,
    linkedTo: { module: 'M9', endpoints: ['/settings/finance'], screen: settingsScreen('finance-year') },
  },
  {
    key: 'chart-of-accounts', label: 'Chart of accounts', group: 'Finance', kind: 'linked', viewPermission: ['finance.view'], starred: false,
    linkedTo: { module: 'M9', endpoints: ['/accounts'], screen: '/finance/accounts' },
  },
  {
    // The Director chooses which account each automatic posting uses; the change asks for "confirm again" and is written to the audit log
    key: 'account-roles', label: 'Account roles', group: 'Finance', kind: 'linked', viewPermission: ['finance.view'], starred: true,
    linkedTo: { module: 'M9', endpoints: ['/settings/finance/account-roles'], screen: settingsScreen('account-roles') },
  },
  {
    key: 'tax-slabs', label: 'Tax slabs', group: 'Finance', kind: 'linked', viewPermission: ['payroll.view', 'finance.view'], starred: false,
    linkedTo: { module: 'M8', endpoints: ['/settings/tax-slabs'], screen: settingsScreen('tax-slabs') },
  },
  { key: 'security', label: 'Password and session rules', group: 'Security and records', kind: 'view', viewPermission: [], starred: true },
  { key: 'alert-rules', label: 'Alert rules', group: 'Security and records', kind: 'stored', viewPermission: [], starred: true },
  { key: 'retention', label: 'Data retention', group: 'Security and records', kind: 'stored', viewPermission: [], starred: false },
  {
    key: 'backups', label: 'Backups', group: 'Security and records', kind: 'linked', viewPermission: ['backup.view'], starred: false,
    linkedTo: { module: 'M12', endpoints: ['/backups/status'], screen: settingsScreen('backups') },
  },
  {
    // `sales.all` as well as `sales.targets`: the Owner views every section (spec 9.12) but does not hold `sales.targets` (the sales-manager duty does)
    key: 'sales', label: 'Sales targets and rules', group: 'Sales', kind: 'linked', viewPermission: ['sales.targets', 'sales.all'], starred: false,
    linkedTo: { module: 'M15', endpoints: ['/settings/modules/sales'], screen: settingsScreen('sales') },
  },
  {
    key: 'sales-tools', label: 'Sales tools', group: 'Sales', kind: 'linked', viewPermission: ['integrations.view'], starred: false,
    linkedTo: { module: 'M16', endpoints: ['/settings/modules/integrations'], screen: '/integrations' },
  },
];

const BY_KEY: ReadonlyMap<string, SettingsSection> = new Map(SETTINGS_SECTIONS.map((s) => [s.key, s]));

/** The section with this key, or undefined (an unknown section is a 404, never an error that names the key). */
export function getSection(key: string): SettingsSection | undefined {
  return BY_KEY.get(key);
}

/** The keys of the sections whose value is stored in `system_settings` and changed through `PATCH /settings/:section`. */
export const STORED_SECTION_KEYS: readonly SettingsSectionKey[] = SETTINGS_SECTIONS.filter((s) => s.kind === 'stored').map((s) => s.key);

export function isStoredSection(key: string): boolean {
  return getSection(key)?.kind === 'stored';
}

/* ------------------------------------------------------------------ who may see and change */

type Permissions = ReadonlySet<string> | readonly string[];
const has = (perms: Permissions, key: string): boolean => (Array.isArray(perms) ? (perms as readonly string[]).includes(key) : (perms as ReadonlySet<string>).has(key));

/** Why a section is hidden (always answered as 404). */
export type SectionHiddenReason = 'no_settings_view' | 'unknown_section' | 'section_gated';

export type SectionAccess = { ok: true; section: SettingsSection } | { ok: false; status: 404; reason: SectionHiddenReason };

/**
 * Whether the caller may open the section (RECONCILIATION A.8). The check order is: `settings.view`, then the section exists, then the
 * section's own view permission. The reason is for the log; the answer to the caller is always the same 404.
 */
export function resolveSectionAccess(perms: Permissions, key: string): SectionAccess {
  if (!has(perms, 'settings.view')) return { ok: false, status: 404, reason: 'no_settings_view' };
  const section = getSection(key);
  if (section === undefined) return { ok: false, status: 404, reason: 'unknown_section' };
  if (section.viewPermission.length > 0 && !section.viewPermission.some((p) => has(perms, p))) return { ok: false, status: 404, reason: 'section_gated' };
  return { ok: true, section };
}

/** True when the caller may see the section (a section object or its key; an unknown key is false). */
export function sectionVisibleTo(perms: Permissions, section: SettingsSection | string): boolean {
  const key = typeof section === 'string' ? section : section.key;
  return resolveSectionAccess(perms, key).ok;
}

/** The view-only sentence a 403 carries. */
export const VIEW_ONLY_MESSAGE = 'View only. The Director changes settings.';

/** The error codes of the settings routes. */
export const SETTINGS_ERROR_CODES = {
  viewOnly: 'view_only',
  editInModule: 'edit_in_module',
  readOnlySection: 'read_only_section',
  versionConflict: 'version_conflict',
  belowPolicyFloor: 'below_policy_floor',
  stepUpRequired: 'step_up_required',
} as const;

export type EditDecision =
  | { ok: true; section: SettingsSection; requiresStepUp: boolean }
  | { ok: false; status: 404; code: 'not_found'; reason: SectionHiddenReason }
  | { ok: false; status: 403; code: 'view_only'; message: string }
  | { ok: false; status: 409; code: 'edit_in_module'; message: string; linkedTo: SettingsLinkedTo }
  | { ok: false; status: 409; code: 'read_only_section'; message: string };

/**
 * May the caller change this section through `PATCH /settings/:section`? In this order:
 *   1. not allowed to see it (no `settings.view`, unknown, gated): 404, so a direct link does not confirm it exists;
 *   2. no `settings.manage` (the Owner and the CTO only view): 403 with the view-only message;
 *   3. a linked or deferred section: 409 `edit_in_module` with where to go;
 *   4. the read-only `security` view: 409 `read_only_section`;
 *   5. a stored section: allowed, `requiresStepUp` when it is starred.
 */
export function decideEdit(perms: Permissions, key: string): EditDecision {
  const access = resolveSectionAccess(perms, key);
  if (!access.ok) return { ok: false, status: 404, code: 'not_found', reason: access.reason };
  const { section } = access;
  if (!has(perms, 'settings.manage')) return { ok: false, status: 403, code: 'view_only', message: VIEW_ONLY_MESSAGE };
  if (section.kind === 'linked' || section.kind === 'deferred') {
    const linkedTo = section.linkedTo as SettingsLinkedTo;
    return {
      ok: false,
      status: 409,
      code: 'edit_in_module',
      message: section.kind === 'deferred' ? 'This section is set up in a module that is not built yet.' : `This section is changed in its own screen (${linkedTo.module}).`,
      linkedTo,
    };
  }
  if (section.kind === 'view') return { ok: false, status: 409, code: 'read_only_section', message: 'These rules are fixed in the system and cannot be changed here.' };
  return { ok: true, section, requiresStepUp: section.starred };
}

/** One row of `GET /settings`: only the sections the caller may open. Without `settings.view` the answer is an empty list. */
export interface SettingsIndexItem {
  section: SettingsSectionKey;
  label: string;
  group: SettingsSectionGroup;
  kind: SettingsSectionKind;
  starred: boolean;
  canView: true;
  canEdit: boolean;
  linkedTo?: SettingsLinkedTo;
}

export function settingsIndexFor(perms: Permissions): SettingsIndexItem[] {
  const items: SettingsIndexItem[] = [];
  for (const s of SETTINGS_SECTIONS) {
    if (!resolveSectionAccess(perms, s.key).ok) continue;
    const item: SettingsIndexItem = { section: s.key, label: s.label, group: s.group, kind: s.kind, starred: s.starred, canView: true, canEdit: decideEdit(perms, s.key).ok };
    if (s.linkedTo) item.linkedTo = s.linkedTo;
    items.push(item);
  }
  return items;
}

/* ------------------------------------------------------------------ audit names and history */

/** The audit target type of every settings change written by Module 12. */
export const SETTINGS_AUDIT_TARGET_TYPE = 'settings';

/** The audit action Module 12 writes when a stored section changes: `settings.alert_rules.changed`. */
export function settingsAuditAction(key: SettingsSectionKey): string {
  return `settings.${key.replace(/-/g, '_')}.changed`;
}

export interface SettingsHistoryFilter {
  /** The audit actions that make up the history of the section. */
  actions: string[];
  /** When set, rows must also have this target type and id. */
  target?: { type: string; id: string };
}

/**
 * Which audit rows are the "recent changes" of a section (`GET /settings/:section/history`, RECONCILIATION B27): the stored sections' own
 * rows, and for a linked section the actions its owning module writes. The section's view rule is applied first (`resolveSectionAccess`),
 * so the CTO sees the history of the sections it may open without holding `audit.view`. `null` = the section has no history here
 * (`security` is fixed; changes of `sales` and `sales-tools` are written by their own module settings, audited as
 * `settings.module.changed`, and are not listed here).
 */
export function settingsHistoryFilter(key: string): SettingsHistoryFilter | null {
  const section = getSection(key);
  if (section === undefined) return null;
  switch (section.key) {
    case 'company':
    case 'alert-rules':
    case 'retention':
      return { actions: [settingsAuditAction(section.key)], target: { type: SETTINGS_AUDIT_TARGET_TYPE, id: section.key } };
    case 'schedule':
      return { actions: ['settings.work_schedule.created', 'settings.office_network.created', 'settings.office_network.archived'] };
    case 'holidays':
      return { actions: ['settings.holiday.created', 'settings.holiday.renamed', 'settings.holiday.archived'] };
    case 'leave-types':
      // Not `settings.leave_entitlement.set`: one person's allowance, with the reason HR typed (it can be medical), is about that
      // person, not a company setting, and this history is read with `settings.view` alone (the CTO, outside their own team).
      return { actions: ['settings.leave_type.created', 'settings.leave_type.updated', 'settings.leave_type.archived'] };
    case 'task-sizes':
      return { actions: ['task.size_rules.changed'] };
    case 'score-weights':
      return { actions: ['settings.score_weights.created'] };
    case 'approval-limits':
    case 'finance-year':
      return { actions: ['finance.settings.changed'], target: { type: SETTINGS_AUDIT_TARGET_TYPE, id: 'finance' } };
    case 'currencies':
      return { actions: ['finance.rate.created'] };
    case 'chart-of-accounts':
      return { actions: ['finance.account.created', 'finance.account.updated', 'finance.bank_account.created', 'finance.bank_account.details_changed'] };
    case 'account-roles':
      return { actions: ['finance.account_role.assigned'] };
    case 'tax-slabs':
      return { actions: ['payroll.tax_slabs.created'] };
    case 'backups':
      return { actions: ['backup.run.requested', 'backup.restore_test.requested', 'backup.restore_test.recorded'] };
    case 'security':
    case 'sales':
    case 'sales-tools':
      return null;
  }
}
