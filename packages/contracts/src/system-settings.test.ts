import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as everything from './index';
import * as settings from './system-settings';
import {
  SETTINGS_ALERT_RULES_DEFAULTS,
  SETTINGS_COMPANY_DEFAULTS,
  SETTINGS_ERROR_CODES,
  SETTINGS_HISTORY_LIMIT_DEFAULT,
  SETTINGS_HISTORY_LIMIT_MAX,
  SETTINGS_MANAGE_PERMISSION,
  SETTINGS_REASON_MAX,
  SETTINGS_REASON_MIN,
  SETTINGS_RETENTION_DEFAULTS,
  SETTINGS_RETENTION_FLOORS,
  SETTINGS_RETENTION_MAX_YEARS,
  SETTINGS_SECTIONS,
  SETTINGS_SECTION_KEYS,
  SETTINGS_SECTION_KINDS,
  SETTINGS_STORED_DEFAULTS,
  SETTINGS_STORED_SCHEMAS,
  SETTINGS_STORED_SECTION_KEYS,
  SETTINGS_VALUES_MAX_BYTES,
  SETTINGS_VALUES_MAX_KEYS,
  SETTINGS_VIEW_PERMISSION,
  settingsAlertRulesValuesSchema,
  settingsBelowFloorBodySchema,
  settingsCanViewSection,
  settingsChangedAction,
  settingsChangedAuditDetailsSchema,
  settingsCompanyValuesSchema,
  settingsEditInModuleBodySchema,
  settingsErrorCodeSchema,
  settingsHistoryQuerySchema,
  settingsHistoryViewSchema,
  settingsIndexItemViewSchema,
  settingsLinkedRecordViewSchema,
  settingsLinkedToSchema,
  settingsPatchRequestSchema,
  settingsRecordViewSchema,
  settingsRetentionFloorProblems,
  settingsRetentionValuesSchema,
  settingsSectionKeySchema,
  settingsSectionMeta,
  type SettingsSectionMeta,
  settingsSectionParamsSchema,
  settingsSecurityViewSchema,
  settingsStoredRecordViewSchema,
  settingsValidationFailedBodySchema,
  settingsVersionConflictBodySchema,
  settingsVersionSchema,
  settingsViewRecordViewSchema,
} from './system-settings';

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(true);
const bad = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(false);
function paths(schema: { safeParse: (v: unknown) => { success: boolean; error?: { issues: Array<{ path: PropertyKey[] }> } } }, value: unknown): string[] {
  const r = schema.safeParse(value);
  return r.success ? [] : (r.error?.issues ?? []).map((i) => i.path.join('.'));
}

const SAVED = '2026-11-20T09:05:00.000Z';
const LATER = '2026-11-21T10:00:00.250Z';
const FRONTEND_KEYS = [
  'company', 'schedule', 'holidays', 'leave-types', 'task-sizes', 'score-weights', 'approval-limits', 'currencies', 'finance-year',
  'chart-of-accounts', 'account-roles', 'tax-slabs', 'security', 'alert-rules', 'sales', 'sales-tools', 'retention', 'backups',
];

// What each person holds, from the permission catalogue (settings.view and the keys that gate sections).
const OWNER = ['settings.view', 'finance.view', 'payroll.view', 'backup.view', 'sales.targets', 'integrations.view', 'audit.view'];
const DIRECTOR = [...OWNER, 'settings.manage'];
const CTO = ['settings.view', 'backup.view', 'integrations.view', 'activity.security'];
const FINANCE = ['finance.view', 'payroll.view'];
const DEVELOPER = ['task.view_own'];

describe('the section catalogue', () => {
  it('has the 18 sections of the screen, in its order, each once', () => {
    expect([...SETTINGS_SECTION_KEYS]).toEqual(FRONTEND_KEYS);
    expect(SETTINGS_SECTIONS.map((s) => s.key)).toEqual(FRONTEND_KEYS);
    expect(new Set(SETTINGS_SECTIONS.map((s) => s.key)).size).toBe(18);
    for (const k of FRONTEND_KEYS) ok(settingsSectionKeySchema, k);
    for (const k of ['approval-limit', 'Company', 'finance', '', 'audit']) bad(settingsSectionKeySchema, k);
  });
  it('has the kinds of the registry: 3 stored, 14 linked, 1 view, none deferred', () => {
    expect([...SETTINGS_SECTION_KINDS]).toEqual(['stored', 'linked', 'view', 'deferred']);
    const keysOf = (kind: string) => SETTINGS_SECTIONS.filter((s) => s.kind === kind).map((s) => s.key);
    expect(keysOf('stored')).toEqual(['company', 'alert-rules', 'retention']);
    expect(keysOf('view')).toEqual(['security']);
    expect(keysOf('deferred')).toEqual([]);
    expect(keysOf('linked')).toHaveLength(14);
    // Modules 15 and 16 are built: their sections point to their own settings routes
    expect(settingsSectionMeta('sales')!.linkedTo).toEqual({ module: 'Sales', endpoint: '/settings/modules/sales', screen: '/sales/targets' });
    expect(settingsSectionMeta('sales-tools')!.linkedTo).toEqual({ module: 'Integrations', endpoint: '/settings/modules/integrations', screen: '/integrations' });
    expect([...SETTINGS_STORED_SECTION_KEYS]).toEqual(keysOf('stored'));
  });
  it('stars the two the plan stars (approval rules, password and session rules), the account roles and the alert rules', () => {
    expect(SETTINGS_SECTIONS.filter((s) => s.starred).map((s) => s.key)).toEqual(['approval-limits', 'account-roles', 'security', 'alert-rules']);
  });
  it('says where every section that is not stored is edited', () => {
    // typed as the contract's section type: today no section is deferred, and the rule for a deferred one stays pinned
    for (const s of SETTINGS_SECTIONS as readonly SettingsSectionMeta[]) {
      if (s.kind === 'stored' || s.kind === 'view') expect(s.linkedTo, s.key).toBeNull();
      else {
        expect(s.linkedTo, s.key).not.toBeNull();
        ok(settingsLinkedToSchema, s.linkedTo);
        expect(s.linkedTo!.screen, s.key).toMatch(/^\//);
        if (s.kind === 'linked') expect(s.linkedTo!.endpoint, s.key).toMatch(/^\//);
        else expect(s.linkedTo!.endpoint, s.key).toBeNull();
      }
    }
  });
  it('gates the finance and sales sections by their own permission, so the CTO never sees them', () => {
    const perms = (key: string) => settingsSectionMeta(key)!.viewPermission;
    for (const key of ['approval-limits', 'currencies', 'finance-year', 'chart-of-accounts', 'account-roles']) expect(perms(key)).toEqual(['finance.view']);
    expect(perms('tax-slabs')).toEqual(['payroll.view', 'finance.view']);
    expect(perms('sales')).toEqual(['sales.targets', 'sales.all']); // the Owner holds sales.all, not sales.targets
    expect(perms('sales-tools')).toEqual(['integrations.view']);
    expect(perms('backups')).toEqual(['backup.view']);
    for (const key of ['company', 'schedule', 'holidays', 'leave-types', 'task-sizes', 'score-weights', 'security', 'alert-rules', 'retention']) expect(perms(key)).toEqual([]);
    for (const s of SETTINGS_SECTIONS) for (const p of s.viewPermission) expect(p).toMatch(/^[a-z_]+\.[a-z_]+$/);
  });
  it('looks a section up, and answers nothing for an unknown name', () => {
    expect(settingsSectionMeta('company')?.kind).toBe('stored');
    for (const k of ['nope', '', '__proto__', 'constructor', 'toString']) expect(settingsSectionMeta(k)).toBeUndefined();
  });
  it('matches the screen: the same sections star and gate (frontend/src/features/system/logic.ts)', () => {
    const file = join(__dirname, '../../../frontend/src/features/system/logic.ts');
    if (!existsSync(file)) return;
    const lines = readFileSync(file, 'utf8').split('\n').filter((l) => /^\s*\{ key: "[a-z-]+"/.test(l));
    expect(lines).toHaveLength(18);
    for (const line of lines) {
      const key = /key: "([a-z-]+)"/.exec(line)![1]!;
      const meta = settingsSectionMeta(key)!;
      expect(meta, key).toBeDefined();
      expect(/protected: true/.test(line), `${key} starred`).toBe(meta.starred);
      const vp = /viewPermission: (\[[^\]]*\]|"[a-z.]+")/.exec(line)?.[1];
      const screenGate = vp ? [...vp.matchAll(/"([a-z._]+)"/g)].map((m) => m[1]) : [];
      // The screen has no gate on "backups"; the server adds backup.view (the CTO, Owner and Director all hold it). On "sales" the
      // server also lets sales.all open it (the Owner views every section).
      const expected = key === 'sales' ? [...screenGate.filter((p) => p !== 'sales.all'), 'sales.all'] : screenGate;
      if (key !== 'backups') expect([...meta.viewPermission], `${key} viewPermission`).toEqual(expected);
    }
  });
  it('shows the section to a person with settings.view and the section\'s own permission', () => {
    for (const s of SETTINGS_SECTIONS) {
      expect(settingsCanViewSection(s, OWNER), `owner ${s.key}`).toBe(true);
      expect(settingsCanViewSection(s, DIRECTOR), `director ${s.key}`).toBe(true);
      expect(settingsCanViewSection(s, FINANCE), `finance ${s.key}`).toBe(false); // no settings.view
      expect(settingsCanViewSection(s, DEVELOPER), `developer ${s.key}`).toBe(false);
      expect(settingsCanViewSection(s, []), `nobody ${s.key}`).toBe(false);
    }
  });
  it('hides the finance and payroll sections from the CTO, and keeps the rest', () => {
    const hidden = SETTINGS_SECTIONS.filter((s) => !settingsCanViewSection(s, CTO)).map((s) => s.key);
    expect(hidden).toEqual(['approval-limits', 'currencies', 'finance-year', 'chart-of-accounts', 'account-roles', 'tax-slabs', 'sales']);
    expect(settingsCanViewSection(settingsSectionMeta('backups')!, CTO)).toBe(true);
    expect(settingsCanViewSection(settingsSectionMeta('security')!, CTO)).toBe(true);
  });
  it('lets any one of a section\'s permissions open it (tax slabs: payroll or finance)', () => {
    const slabs = settingsSectionMeta('tax-slabs')!;
    expect(settingsCanViewSection(slabs, ['settings.view', 'payroll.view'])).toBe(true);
    expect(settingsCanViewSection(slabs, ['settings.view', 'finance.view'])).toBe(true);
    expect(settingsCanViewSection(slabs, ['settings.view'])).toBe(false);
    expect(settingsCanViewSection(slabs, ['payroll.view'])).toBe(false);
  });
  it('names the two permissions', () => {
    expect(SETTINGS_VIEW_PERMISSION).toBe('settings.view');
    expect(SETTINGS_MANAGE_PERMISSION).toBe('settings.manage');
  });
  it('builds the audit action of a change: settings.<section with underscores>.changed', () => {
    expect(settingsChangedAction('alert-rules')).toBe('settings.alert_rules.changed');
    expect(settingsChangedAction('company')).toBe('settings.company.changed');
    expect(settingsChangedAction('leave-types')).toBe('settings.leave_types.changed');
  });
  it('names every error code the server answers with', () => {
    expect([...SETTINGS_ERROR_CODES]).toEqual(['validation_failed', 'below_policy_floor', 'nothing_changed', 'view_only', 'step_up_required', 'edit_in_module', 'read_only_section', 'version_conflict']);
    for (const c of SETTINGS_ERROR_CODES) ok(settingsErrorCodeSchema, c);
    bad(settingsErrorCodeSchema, 'stale_settings');
    bad(settingsErrorCodeSchema, 'section_owned_elsewhere');
  });
});

describe('company section', () => {
  const company = { ...SETTINGS_COMPANY_DEFAULTS, legalName: 'Aceva (Private) Limited', ntn: '8834521-6', secpNumber: '0187342', address: 'House 12, Block B, Dadu, Sindh, Pakistan', phone: '+92 25 4711 200', website: 'acevatech.com', outreachPostalAddress: 'Aceva (Private) Limited, House 12, Block B, Dadu, Sindh 76200, Pakistan' };
  it('accepts the demo company and the defaults', () => {
    ok(settingsCompanyValuesSchema, company);
    ok(settingsCompanyValuesSchema, SETTINGS_COMPANY_DEFAULTS);
    ok(settingsCompanyValuesSchema, { ...company, website: 'https://acevatech.com/about', phone: '(025) 4711-200', tradingName: '' });
  });
  it('trims the text', () => {
    expect(settingsCompanyValuesSchema.parse({ ...company, legalName: '  Aceva  ' }).legalName).toBe('Aceva');
  });
  it('limits every field', () => {
    ok(settingsCompanyValuesSchema, { ...company, legalName: 'ab' });
    for (const patch of [{ legalName: 'a' }, { legalName: 'x'.repeat(121) }, { tradingName: 'x'.repeat(121) }, { ntn: '1'.repeat(21) }, { secpNumber: 'x'.repeat(31) }, { address: 'x'.repeat(301) }, { phone: '1'.repeat(31) }, { website: `${'a'.repeat(120)}.com` }, { outreachPostalAddress: 'x'.repeat(301) }]) bad(settingsCompanyValuesSchema, { ...company, ...patch });
    ok(settingsCompanyValuesSchema, { ...company, address: 'x'.repeat(300), legalName: 'x'.repeat(120) });
  });
  it('refuses markup and control characters in the free texts (they are printed on invoices and payslips)', () => {
    for (const field of ['legalName', 'tradingName', 'address', 'outreachPostalAddress'] as const) {
      for (const text of ['Aceva <script>', 'Aceva > Co', 'line\nbreak', 'tab\tx', 'nul\u0000x', 'flip‮x', 'zero​width']) bad(settingsCompanyValuesSchema, { ...company, [field]: text });
    }
  });
  it('checks the number formats, the same ones the server saves', () => {
    for (const ntn of ['abc', '8834521/6', '88 34']) bad(settingsCompanyValuesSchema, { ...company, ntn });
    for (const secpNumber of ['01;87', '<1>']) bad(settingsCompanyValuesSchema, { ...company, secpNumber });
    ok(settingsCompanyValuesSchema, { ...company, secpNumber: 'CUIN 0187/342-A' });
    for (const phone of ['call me', '+92 25 4711 200 ext <1>', '1'.repeat(31)]) bad(settingsCompanyValuesSchema, { ...company, phone });
    ok(settingsCompanyValuesSchema, { ...company, phone: '+92 (25) 4711-200' });
  });
  it('accepts only a host name as the website, and only a bare domain as the email domain', () => {
    for (const website of ['javascript:alert(1)', 'http://', 'ftp://acevatech.com', 'acevatech', 'acevatech.com/a b', '//evil.example', 'http://a.com/<x>', 'data:text/html,x', `${'a'.repeat(97)}.com`]) bad(settingsCompanyValuesSchema, { ...company, website });
    for (const emailDomain of ['user@acevatech.com', 'https://acevatech.com', 'acevatech.com/x', '-a.com', 'acevatech']) bad(settingsCompanyValuesSchema, { ...company, emailDomain });
    ok(settingsCompanyValuesSchema, { ...company, emailDomain: 'mail.acevatech.com', website: '' });
    ok(settingsCompanyValuesSchema, { ...company, website: 'https://www.acevatech.com/about?x=1' });
  });
  it('refuses a missing legal name, an extra field and a non-text value', () => {
    const { legalName: _l, ...rest } = company;
    bad(settingsCompanyValuesSchema, rest);
    bad(settingsCompanyValuesSchema, { ...company, logoUrl: 'x' });
    bad(settingsCompanyValuesSchema, { ...company, ntn: 8834521 });
    bad(settingsCompanyValuesSchema, { ...company, legalName: null });
  });
});

describe('alert-rules section', () => {
  const rules = { ...SETTINGS_ALERT_RULES_DEFAULTS };
  it('holds exactly the eight Module 4 fields: the thresholds of the sales tool alerts belong to Module 16', () => {
    ok(settingsAlertRulesValuesSchema, SETTINGS_ALERT_RULES_DEFAULTS);
    expect(SETTINGS_ALERT_RULES_DEFAULTS).toEqual({ newDevice: true, newCity: true, outsideHours: true, outsideFrom: '20:00', outsideTo: '07:00', largeExportRows: 500, salaryViewsPerHour: 5, financeAttempts: 3 });
    for (const patch of [{ syncFailingMinutes: 60 }, { creditsBelow: 1000 }, { bounceRatePct: 3 }]) bad(settingsAlertRulesValuesSchema, { ...rules, ...patch });
  });
  it('accepts a window over midnight and an empty window', () => {
    ok(settingsAlertRulesValuesSchema, { ...rules, outsideFrom: '20:00', outsideTo: '07:00' });
    ok(settingsAlertRulesValuesSchema, { ...rules, outsideFrom: '08:00', outsideTo: '08:00' });
    ok(settingsAlertRulesValuesSchema, { ...rules, outsideFrom: '00:00', outsideTo: '23:59' });
  });
  it('refuses bad times', () => {
    for (const t of ['25:00', '24:00', '9:00', '09:60', '0900', '09:00:00', '', 'noon', 900]) {
      bad(settingsAlertRulesValuesSchema, { ...rules, outsideFrom: t });
      bad(settingsAlertRulesValuesSchema, { ...rules, outsideTo: t });
    }
  });
  it('limits the thresholds', () => {
    for (const patch of [{ largeExportRows: 0 }, { largeExportRows: 1_000_001 }, { largeExportRows: 1.5 }, { largeExportRows: '500' }, { salaryViewsPerHour: 0 }, { salaryViewsPerHour: 1001 }, { financeAttempts: 0 }, { financeAttempts: 1001 }, { financeAttempts: -3 }]) bad(settingsAlertRulesValuesSchema, { ...rules, ...patch });
    for (const patch of [{ largeExportRows: 1 }, { largeExportRows: 1_000_000 }, { salaryViewsPerHour: 1000 }, { financeAttempts: 1000 }]) ok(settingsAlertRulesValuesSchema, { ...rules, ...patch });
  });
  it('wants real booleans for the switches and refuses an unlisted field', () => {
    for (const patch of [{ newDevice: 'true' }, { newCity: 1 }, { outsideHours: null }, { extra: 1 }]) bad(settingsAlertRulesValuesSchema, { ...rules, ...patch });
    const { newDevice: _n, ...missing } = rules;
    bad(settingsAlertRulesValuesSchema, missing);
  });
});

describe('retention section', () => {
  it('holds the plan floors: sessions 1 year, actions 3 years, finance 10 years', () => {
    expect(SETTINGS_RETENTION_FLOORS).toEqual({ sessionsYears: 1, actionsYears: 3, financeYears: 10 });
    expect(SETTINGS_RETENTION_DEFAULTS).toEqual({ sessionsYears: 1, actionsYears: 3, financeYears: 10 });
    ok(settingsRetentionValuesSchema, SETTINGS_RETENTION_DEFAULTS);
  });
  it('accepts longer times', () => {
    ok(settingsRetentionValuesSchema, { sessionsYears: 2, actionsYears: 5, financeYears: 12 });
    ok(settingsRetentionValuesSchema, { sessionsYears: SETTINGS_RETENTION_MAX_YEARS, actionsYears: SETTINGS_RETENTION_MAX_YEARS, financeYears: SETTINGS_RETENTION_MAX_YEARS });
  });
  it('refuses a time below the floor, one field at a time', () => {
    expect(paths(settingsRetentionValuesSchema, { ...SETTINGS_RETENTION_DEFAULTS, sessionsYears: 0 })).toEqual(['sessionsYears']);
    expect(paths(settingsRetentionValuesSchema, { ...SETTINGS_RETENTION_DEFAULTS, actionsYears: 2 })).toEqual(['actionsYears']);
    expect(paths(settingsRetentionValuesSchema, { ...SETTINGS_RETENTION_DEFAULTS, financeYears: 9 })).toEqual(['financeYears']);
    ok(settingsRetentionValuesSchema, { ...SETTINGS_RETENTION_DEFAULTS, financeYears: 10 });
  });
  it('refuses fractions, negatives, text, a time above the sanity limit and an unlisted field', () => {
    for (const patch of [{ sessionsYears: 1.5 }, { actionsYears: -3 }, { financeYears: '10' }, { financeYears: null }, { sessionsYears: SETTINGS_RETENTION_MAX_YEARS + 1 }, { rawSyncDays: 30 }]) bad(settingsRetentionValuesSchema, { ...SETTINGS_RETENTION_DEFAULTS, ...patch });
    bad(settingsRetentionValuesSchema, { sessionsYears: 1, actionsYears: 3 });
  });
  it('lists the fields below the floor for the 400 below_policy_floor answer', () => {
    expect(settingsRetentionFloorProblems({ sessionsYears: 0 })).toEqual([{ field: 'sessionsYears', floor: 1 }]);
    expect(settingsRetentionFloorProblems({ sessionsYears: 0, actionsYears: 2, financeYears: 9 })).toEqual([
      { field: 'sessionsYears', floor: 1 },
      { field: 'actionsYears', floor: 3 },
      { field: 'financeYears', floor: 10 },
    ]);
    expect(settingsRetentionFloorProblems({ financeYears: 10 })).toEqual([]);
    expect(settingsRetentionFloorProblems({ financeYears: 12, actionsYears: 3 })).toEqual([]);
    expect(settingsRetentionFloorProblems({})).toEqual([]);
    expect(settingsRetentionFloorProblems({ financeYears: '1', sessionsYears: null, other: 0 })).toEqual([]);
  });
});

describe('the stored sections together', () => {
  it('has a schema and defaults for each stored section, and the defaults satisfy their schema', () => {
    expect(Object.keys(SETTINGS_STORED_SCHEMAS).sort()).toEqual([...SETTINGS_STORED_SECTION_KEYS].sort());
    expect(Object.keys(SETTINGS_STORED_DEFAULTS).sort()).toEqual([...SETTINGS_STORED_SECTION_KEYS].sort());
    for (const key of SETTINGS_STORED_SECTION_KEYS) ok(SETTINGS_STORED_SCHEMAS[key], SETTINGS_STORED_DEFAULTS[key]);
  });
});

describe('security view', () => {
  const security = { minLength: 10, historyCount: 3, lockoutAttempts: 5, idleMinutes: 30, financeIdleMinutes: 10, maxSessionHours: 12, resetLinkMinutes: 15, twoFactor: 'The Owner, the Director, the CTO and everyone who works on finance' };
  it('accepts the real numbers of the login code', () => {
    ok(settingsSecurityViewSchema, security);
  });
  it('refuses zero or absurd numbers, a missing line and extra fields', () => {
    for (const patch of [{ minLength: 0 }, { minLength: 129 }, { lockoutAttempts: 0 }, { idleMinutes: 0 }, { idleMinutes: 1441 }, { financeIdleMinutes: 1.5 }, { maxSessionHours: 169 }, { resetLinkMinutes: -1 }, { twoFactor: '' }, { historyCount: -1 }, { rememberMeForFinance: false }]) bad(settingsSecurityViewSchema, { ...security, ...patch });
    const { twoFactor: _t, ...missing } = security;
    bad(settingsSecurityViewSchema, missing);
  });
});

describe('the version of a saved section', () => {
  it('is the ISO time of the last save with milliseconds, exactly as the server writes it', () => {
    for (const v of [SAVED, LATER, '2026-01-31T23:59:59.999Z']) ok(settingsVersionSchema, v);
    for (const v of ['2026-11-25T09:30:12Z', '2026-11-25T09:30:12.480+05:00', '2026-11-25 09:30:12.480Z', '2026-02-30T00:00:00.000Z', '2026-11-25T09:30:12.480Z\n', '3', 3, 0, '']) bad(settingsVersionSchema, v);
  });
});

describe('PATCH /settings/:section request', () => {
  const patch = { value: { largeExportRows: 400 }, reason: 'Fewer false alarms on payroll days', version: SAVED };
  it('accepts a change, a first change (version null) and a nested value', () => {
    ok(settingsPatchRequestSchema, patch);
    ok(settingsPatchRequestSchema, { ...patch, version: null });
    ok(settingsPatchRequestSchema, { ...patch, value: { a: { b: [1, 2, { c: null }] }, outsideFrom: '19:00' } });
  });
  it('wants a reason of 5 to 500 characters on one line', () => {
    ok(settingsPatchRequestSchema, { ...patch, reason: 'abcde' });
    ok(settingsPatchRequestSchema, { ...patch, reason: 'x'.repeat(SETTINGS_REASON_MAX) });
    for (const reason of ['', 'abcd', '     ', 'x'.repeat(SETTINGS_REASON_MAX + 1), 'two lines\nhere', 'nul\u0000xx', 'flip‮xx', 7, null]) bad(settingsPatchRequestSchema, { ...patch, reason });
    expect(SETTINGS_REASON_MIN).toBe(5);
    const { reason: _r, ...noReason } = patch;
    bad(settingsPatchRequestSchema, noReason);
  });
  it('wants the version the person loaded: the text GET returned, or null', () => {
    for (const version of [0, 3, '3', '', 'yesterday', '2026-11-20T09:05:00Z', undefined]) bad(settingsPatchRequestSchema, { ...patch, version });
    const { version: _v, ...noVersion } = patch;
    bad(settingsPatchRequestSchema, noVersion);
  });
  it('wants at least one value, at most 40 values and 8 KB, under the key value', () => {
    bad(settingsPatchRequestSchema, { ...patch, value: {} });
    bad(settingsPatchRequestSchema, { ...patch, value: [] });
    bad(settingsPatchRequestSchema, { ...patch, value: null });
    bad(settingsPatchRequestSchema, { ...patch, value: 'x' });
    const { value, ...rest } = patch;
    bad(settingsPatchRequestSchema, { ...rest, values: value });
    const keys = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, i]));
    ok(settingsPatchRequestSchema, { ...patch, value: keys(SETTINGS_VALUES_MAX_KEYS) });
    bad(settingsPatchRequestSchema, { ...patch, value: keys(SETTINGS_VALUES_MAX_KEYS + 1) });
    ok(settingsPatchRequestSchema, { ...patch, value: { text: 'x'.repeat(SETTINGS_VALUES_MAX_BYTES - 20) } });
    bad(settingsPatchRequestSchema, { ...patch, value: { text: 'x'.repeat(SETTINGS_VALUES_MAX_BYTES) } });
    bad(settingsPatchRequestSchema, { ...patch, value: { text: 'é'.repeat(SETTINGS_VALUES_MAX_BYTES / 2) } });
    bad(settingsPatchRequestSchema, { ...patch, value: { '': 1 } });
    bad(settingsPatchRequestSchema, { ...patch, value: { ['k'.repeat(61)]: 1 } });
  });
  it('refuses any other field (the section comes from the path)', () => {
    for (const extra of [{ section: 'company' }, { empId: 'ACV-0003' }, { stepUp: 'x' }, { password: 'x' }]) bad(settingsPatchRequestSchema, { ...patch, ...extra });
  });
  it('does not let a prototype key through into the merged values', () => {
    const hostile = JSON.parse(`{"value":{"__proto__":{"polluted":true},"largeExportRows":5},"reason":"abcde","version":"${SAVED}"}`);
    const parsed = settingsPatchRequestSchema.safeParse(hostile);
    if (parsed.success) {
      expect(Object.getPrototypeOf(parsed.data.value)).toBe(Object.prototype);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect((parsed.data.value as Record<string, unknown>).polluted).toBeUndefined();
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('section path and history query', () => {
  it('checks only the shape of the section name (an unknown or hidden section is the service\'s 404)', () => {
    for (const section of ['alert-rules', 'company', 'nope', 'a1']) ok(settingsSectionParamsSchema, { section });
    for (const section of ['Alert-Rules', '../x', 'a/b', '', '-a', '1a', 'x'.repeat(61), 'a b', 'a_b', '%2e%2e']) bad(settingsSectionParamsSchema, { section });
  });
  it('limits the history to the newest 5 by default and 50 at most', () => {
    expect(settingsHistoryQuerySchema.parse({}).limit).toBe(SETTINGS_HISTORY_LIMIT_DEFAULT);
    expect(SETTINGS_HISTORY_LIMIT_DEFAULT).toBe(5);
    expect(settingsHistoryQuerySchema.parse({ limit: '10' }).limit).toBe(10);
    ok(settingsHistoryQuerySchema, { limit: SETTINGS_HISTORY_LIMIT_MAX });
    for (const limit of [0, 51, -1, 1.5, 'all']) bad(settingsHistoryQuerySchema, { limit });
  });
});

describe('GET /settings index item', () => {
  const stored = { section: 'alert-rules', kind: 'stored', starred: false, canView: true, canEdit: true, version: SAVED, updatedAt: SAVED, updatedBy: 'ACV-0003', linkedTo: null };
  const linked = { section: 'schedule', kind: 'linked', starred: false, canView: true, canEdit: false, version: null, updatedAt: null, updatedBy: null, linkedTo: settingsSectionMeta('schedule')!.linkedTo };
  it('accepts a stored section, one not saved yet, and a linked one', () => {
    ok(settingsIndexItemViewSchema, stored);
    ok(settingsIndexItemViewSchema, { ...stored, version: null, updatedAt: null, updatedBy: null });
    expect(paths(settingsIndexItemViewSchema, { ...stored, version: LATER })).toEqual(['version']);
    expect(paths(settingsIndexItemViewSchema, { ...stored, version: null })).toEqual(['version']);
    ok(settingsIndexItemViewSchema, linked);
  });
  it('refuses an unknown section or kind, a bad stamp and any other field', () => {
    for (const patch of [{ section: 'nope' }, { kind: 'editable' }, { updatedBy: 'admin' }, { updatedAt: 'x' }, { version: 2 }, { canEdit: 'yes' }, { protected: true }]) bad(settingsIndexItemViewSchema, { ...stored, ...patch });
  });
});

describe('GET /settings/:section answers', () => {
  const company = { section: 'company', kind: 'stored', starred: false, values: { ...SETTINGS_COMPANY_DEFAULTS }, version: null, isDefault: true, updatedAt: null, updatedBy: null, canEdit: true };
  const retention = { section: 'retention', kind: 'stored', starred: false, values: { sessionsYears: 2, actionsYears: 3, financeYears: 10 }, version: SAVED, isDefault: false, updatedAt: SAVED, updatedBy: 'ACV-0003', canEdit: false };
  const security = { section: 'security', kind: 'view', starred: true, canEdit: false, values: { minLength: 10, historyCount: 3, lockoutAttempts: 5, idleMinutes: 30, financeIdleMinutes: 10, maxSessionHours: 12, resetLinkMinutes: 15, twoFactor: 'Owner, Director, CTO and finance people' } };
  const linked = { section: 'task-sizes', kind: 'linked', starred: false, canEdit: false, linkedTo: settingsSectionMeta('task-sizes')!.linkedTo };
  const deferred = { section: 'sales', kind: 'deferred', starred: false, canEdit: false, linkedTo: settingsSectionMeta('sales')!.linkedTo };

  it('accepts each of the shapes, through the one union', () => {
    for (const record of [company, retention, security, linked, deferred]) ok(settingsRecordViewSchema, record);
  });
  it('picks the right shape for each kind', () => {
    ok(settingsStoredRecordViewSchema, retention);
    ok(settingsViewRecordViewSchema, security);
    ok(settingsLinkedRecordViewSchema, linked);
    ok(settingsLinkedRecordViewSchema, deferred);
    bad(settingsStoredRecordViewSchema, security);
    bad(settingsViewRecordViewSchema, retention);
    bad(settingsLinkedRecordViewSchema, retention);
  });
  it('says no version and isDefault go together, with no stamps; a saved row has its save time as the version', () => {
    expect(paths(settingsStoredRecordViewSchema, { ...company, isDefault: false })).toEqual(['isDefault', 'updatedAt']);
    expect(paths(settingsStoredRecordViewSchema, { ...retention, version: null })).toEqual(['isDefault']);
    expect(paths(settingsStoredRecordViewSchema, { ...retention, isDefault: true })).toEqual(['isDefault', 'updatedAt']);
    expect(paths(settingsStoredRecordViewSchema, { ...company, updatedAt: SAVED })).toEqual(['updatedAt']);
    expect(paths(settingsStoredRecordViewSchema, { ...retention, updatedAt: null })).toEqual(['updatedAt']);
    expect(paths(settingsStoredRecordViewSchema, { ...retention, version: LATER })).toEqual(['version']);
    bad(settingsStoredRecordViewSchema, { ...retention, version: 4 });
  });
  it('keeps a field a later module added to a stored row (a PATCH refuses it, a GET returns it)', () => {
    ok(settingsStoredRecordViewSchema, { ...retention, values: { ...retention.values, rawSyncDays: 30 } });
    bad(settingsRetentionValuesSchema, { ...retention.values, rawSyncDays: 30 });
  });
  it('checks the stored values against the section\'s own schema', () => {
    bad(settingsStoredRecordViewSchema, { ...retention, values: { sessionsYears: 0, actionsYears: 3, financeYears: 10 } });
    bad(settingsStoredRecordViewSchema, { ...retention, values: { sessionsYears: 1 } });
    bad(settingsStoredRecordViewSchema, { ...company, values: { ...SETTINGS_COMPANY_DEFAULTS, ntn: 'abc' } });
    bad(settingsStoredRecordViewSchema, { section: 'alert-rules', kind: 'stored', starred: false, values: { ...SETTINGS_ALERT_RULES_DEFAULTS, outsideFrom: '25:00' }, version: SAVED, isDefault: false, updatedAt: SAVED, updatedBy: 'ACV-0003', canEdit: true });
    expect(paths(settingsStoredRecordViewSchema, { ...retention, values: { sessionsYears: 0, actionsYears: 3, financeYears: 10 } })).toEqual(['values.sessionsYears']);
  });
  it('says only a stored section has stored values', () => {
    bad(settingsStoredRecordViewSchema, { ...retention, section: 'security' });
    bad(settingsStoredRecordViewSchema, { ...retention, section: 'schedule' });
    bad(settingsStoredRecordViewSchema, { ...retention, section: 'nope' });
  });
  it('never lets the read-only and linked sections be editable', () => {
    bad(settingsViewRecordViewSchema, { ...security, canEdit: true });
    bad(settingsLinkedRecordViewSchema, { ...linked, canEdit: true });
    bad(settingsViewRecordViewSchema, { ...security, section: 'company' });
  });
  it('carries no values for a linked section and no unlisted field anywhere', () => {
    bad(settingsLinkedRecordViewSchema, { ...linked, values: {} });
    bad(settingsLinkedRecordViewSchema, { ...linked, linkedTo: null });
    bad(settingsViewRecordViewSchema, { ...security, values: { ...security.values, secret: 'x' } });
    bad(settingsStoredRecordViewSchema, { ...retention, updatedBy: ID_LIKE });
  });
});
const ID_LIKE = '3f2b8c1e-5d4a-4b6f-9a0e-1c2d3e4f5a6b';

describe('GET /settings/:section/history', () => {
  const item = { at: SAVED, empId: 'ACV-0003', reason: 'Fewer false alarms', version: SAVED, changes: [{ field: 'largeExportRows', from: '500', to: '400' }] };
  it('accepts the newest changes, an old change without a version and a change by the system', () => {
    ok(settingsHistoryViewSchema, { section: 'alert-rules', items: [item, { ...item, reason: null, version: null, changes: [] }, { ...item, empId: 'system' }] });
    ok(settingsHistoryViewSchema, { section: 'approval-limits', items: [] });
  });
  it('limits the list to 50 and refuses a bad item', () => {
    ok(settingsHistoryViewSchema, { section: 'company', items: Array.from({ length: SETTINGS_HISTORY_LIMIT_MAX }, () => item) });
    bad(settingsHistoryViewSchema, { section: 'company', items: Array.from({ length: SETTINGS_HISTORY_LIMIT_MAX + 1 }, () => item) });
    for (const patch of [{ at: 'x' }, { empId: 'admin' }, { reason: 'x'.repeat(501) }, { version: 3 }, { changes: [{ field: '', from: 'a', to: 'b' }] }, { actorId: ID_LIKE }]) bad(settingsHistoryViewSchema, { section: 'company', items: [{ ...item, ...patch }] });
    bad(settingsHistoryViewSchema, { section: 'nope', items: [] });
  });
});

describe('error bodies', () => {
  it('edit_in_module carries the place to edit (extra framework fields are ignored)', () => {
    const body = { statusCode: 409, code: 'edit_in_module', message: 'Edit this in Attendance', linkedTo: settingsSectionMeta('holidays')!.linkedTo, error: 'Conflict' };
    ok(settingsEditInModuleBodySchema, body);
    bad(settingsEditInModuleBodySchema, { ...body, code: 'stale_settings' });
    bad(settingsEditInModuleBodySchema, { ...body, statusCode: 403 });
    bad(settingsEditInModuleBodySchema, { ...body, linkedTo: null });
  });
  it('version_conflict carries the current version and values so the screen can reload', () => {
    const body = { statusCode: 409, code: 'version_conflict', message: 'Someone else changed this', version: LATER, values: { largeExportRows: 300 } };
    ok(settingsVersionConflictBodySchema, body);
    ok(settingsVersionConflictBodySchema, { ...body, version: null });
    bad(settingsVersionConflictBodySchema, { ...body, version: 5 });
    bad(settingsVersionConflictBodySchema, { ...body, values: [] });
    bad(settingsVersionConflictBodySchema, { ...body, code: 'edit_in_module' });
    const { values: _v, ...noValues } = body;
    bad(settingsVersionConflictBodySchema, noValues);
  });
  it('validation_failed lists the problems by field', () => {
    const body = { statusCode: 400, code: 'validation_failed', message: 'Validation failed', issues: [{ path: 'value.address', code: 'invalid', message: 'Remove < and > from the text' }, { path: 'x', code: 'unknown_key', message: 'This setting does not exist' }] };
    ok(settingsValidationFailedBodySchema, body);
    bad(settingsValidationFailedBodySchema, { ...body, issues: [] });
    bad(settingsValidationFailedBodySchema, { ...body, code: 'bad_request' });
  });
  it('below_policy_floor names the field and the floor', () => {
    const body = { statusCode: 400, code: 'below_policy_floor', message: 'Keep finance records at least 10 years', field: 'financeYears', floor: 10 };
    ok(settingsBelowFloorBodySchema, body);
    bad(settingsBelowFloorBodySchema, { ...body, field: 'rawSyncDays' });
    bad(settingsBelowFloorBodySchema, { ...body, floor: -1 });
    bad(settingsBelowFloorBodySchema, { ...body, statusCode: 409 });
  });
});

describe('settings.<section>.changed audit details', () => {
  it('holds the old and new values, the new version and the names of hidden fields, nothing else', () => {
    ok(settingsChangedAuditDetailsSchema, { before: { largeExportRows: 500 }, after: { largeExportRows: 400 }, version: SAVED });
    ok(settingsChangedAuditDetailsSchema, { before: {}, after: { legalName: 'Aceva' }, version: SAVED, hiddenFields: ['apiKey'] });
    for (const patch of [{ version: 1 }, { version: 'x' }, { before: [] }, { after: null }, { reason: 'x' }, { values: {} }, { hiddenFields: 'apiKey' }]) bad(settingsChangedAuditDetailsSchema, { before: {}, after: {}, version: SAVED, ...patch });
  });
});

// ----------------------------------------------------------------------------------------------------------------- no clashes

/** Every name a contracts file exports, types and interfaces included (those do not exist at run time, so the source is read). */
function exportedNames(text: string): string[] {
  const names = new Set<string>();
  for (const m of text.matchAll(/^export\s+(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:const|let|var|function|class|enum|interface|type)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]!);
  for (const m of text.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const part of m[1]!.split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  return [...names];
}

describe('no name clashes with the other contracts files', () => {
  const dir = __dirname;
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && f !== 'index.ts');
  const own = exportedNames(readFileSync(join(dir, 'system-settings.ts'), 'utf8'));

  it('reads this file and the others', () => {
    expect(files).toEqual(expect.arrayContaining(['system-settings.ts', 'ledger.ts', 'audit.ts', 'shared.ts']));
    expect(own.length).toBeGreaterThan(60);
    expect(own).toContain('SettingsRecordView'); // a type: found only because the source is read
    expect(own).toContain('SettingsSectionMeta'); // an interface
    expect(own).toContain('settingsPatchRequestSchema');
  });
  it('system-settings.ts exports no name that another contracts file exports', () => {
    const clashes: string[] = [];
    for (const file of files.filter((f) => f !== 'system-settings.ts')) {
      const others = new Set(exportedNames(readFileSync(join(dir, file), 'utf8')));
      for (const name of own) if (others.has(name)) clashes.push(`${name} (also in ${file})`);
    }
    expect(clashes).toEqual([]);
  });
  it('every name starts with Settings (any case style)', () => {
    expect(own.filter((n) => !/^(?:Settings|settings|SETTINGS_)/.test(n))).toEqual([]);
  });
  it('leaves the finance settings of ledger.ts alone', () => {
    const ledger = new Set(exportedNames(readFileSync(join(dir, 'ledger.ts'), 'utf8')));
    for (const name of ['financeSettingsSchema', 'FinanceSettingsView']) {
      expect(ledger.has(name), name).toBe(true);
      expect(own, name).not.toContain(name);
    }
  });
  it('reaches the website and the server through index.ts: every run-time name is the same object there', () => {
    const all = everything as Record<string, unknown>;
    const values = Object.keys(settings);
    expect(values.length).toBeGreaterThan(40);
    for (const name of values) expect(all[name], name).toBe((settings as Record<string, unknown>)[name]);
  });
  it('index.ts has the one export line for system-settings', () => {
    const index = readFileSync(join(dir, 'index.ts'), 'utf8');
    expect(index.match(/export \* from '\.\/system-settings';/g)).toHaveLength(1);
  });
});
