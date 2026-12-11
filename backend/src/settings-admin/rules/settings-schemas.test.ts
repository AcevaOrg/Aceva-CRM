import { describe, expect, it } from 'vitest';
import { ALERT_RULE_DEFAULTS, alertRuleSettingsSchema } from '../../activity/rules/alert-rules';
import {
  ALERT_RULES_DEFAULTS,
  COMPANY_DEFAULTS,
  RETENTION_DEFAULTS,
  RETENTION_FLOORS,
  STORED_SECTION_DEFAULTS,
  STORED_SECTION_FIELDS,
  STORED_SECTION_SCHEMAS,
  alertRulesSectionSchema,
  companySectionSchema,
  effectiveValues,
  isStoredSectionKey,
  mergeSection,
  retentionFloorViolations,
  retentionSectionSchema,
  settingsPatchBodySchema,
  type SettingsIssue,
  type StoredSectionKey,
} from './settings-schemas';
import { STORED_SECTION_KEYS } from './settings-registry';

const issuesOf = (result: ReturnType<typeof mergeSection>): SettingsIssue[] => {
  if (result.ok) throw new Error('expected an invalid result');
  return result.issues;
};
const valuesOf = (result: ReturnType<typeof mergeSection>): Record<string, unknown> => {
  if (!result.ok) throw new Error(`expected a valid result, got ${JSON.stringify(result.issues)}`);
  return result.values;
};

describe('the defaults', () => {
  it('are valid for their own schema, section by section', () => {
    for (const key of STORED_SECTION_KEYS) {
      const parsed = STORED_SECTION_SCHEMAS[key as StoredSectionKey].safeParse(STORED_SECTION_DEFAULTS[key as StoredSectionKey]);
      expect(parsed.success, key).toBe(true);
    }
  });

  it('cover exactly the fields of each schema', () => {
    for (const key of STORED_SECTION_KEYS) {
      expect(Object.keys(STORED_SECTION_DEFAULTS[key as StoredSectionKey]).sort(), key).toEqual([...STORED_SECTION_FIELDS[key as StoredSectionKey]].sort());
    }
  });

  it('are the three stored sections of the registry', () => {
    expect(Object.keys(STORED_SECTION_SCHEMAS).sort()).toEqual([...STORED_SECTION_KEYS].sort());
    expect(isStoredSectionKey('company') && isStoredSectionKey('alert-rules') && isStoredSectionKey('retention')).toBe(true);
    expect(isStoredSectionKey('security')).toBe(false);
  });

  it('do not invent registration numbers, an address or a phone', () => {
    expect(COMPANY_DEFAULTS.ntn).toBe('');
    expect(COMPANY_DEFAULTS.secpNumber).toBe('');
    expect(COMPANY_DEFAULTS.address).toBe('');
    expect(COMPANY_DEFAULTS.phone).toBe('');
    expect(COMPANY_DEFAULTS.emailDomain).toBe('acevatech.com');
  });

  it('keep the Module 4 defaults for the alert rules and nothing of Module 16', () => {
    expect(ALERT_RULES_DEFAULTS).toEqual({ ...ALERT_RULE_DEFAULTS });
    expect(ALERT_RULES_DEFAULTS.largeExportRows).toBe(500);
    expect(ALERT_RULES_DEFAULTS.outsideFrom).toBe('20:00');
  });

  it('start the retention at the plan floors', () => {
    expect(RETENTION_DEFAULTS).toEqual({ sessionsYears: 1, actionsYears: 3, financeYears: 10 });
    expect(RETENTION_FLOORS).toEqual(RETENTION_DEFAULTS);
  });
});

describe('company', () => {
  const merge = (patch: Record<string, unknown>) => mergeSection('company', { ...COMPANY_DEFAULTS }, patch);

  it('accepts good values and keeps the others', () => {
    const values = valuesOf(merge({ legalName: 'Aceva (Private) Limited', ntn: '8834521-6', secpNumber: '0187342', phone: '+92 25 4711 200', website: 'https://acevatech.com', address: 'House 12, Block B, Dadu, Sindh, Pakistan' }));
    expect(values).toMatchObject({ legalName: 'Aceva (Private) Limited', ntn: '8834521-6', secpNumber: '0187342', phone: '+92 25 4711 200', website: 'https://acevatech.com', tradingName: 'Aceva' });
  });

  it('trims text', () => {
    expect(valuesOf(merge({ legalName: '  Aceva Tech  ' })).legalName).toBe('Aceva Tech');
  });

  it('refuses a legal name that is too short or too long', () => {
    expect(issuesOf(merge({ legalName: 'A' }))[0]).toMatchObject({ path: 'legalName', code: 'invalid' });
    expect(issuesOf(merge({ legalName: ' ' }))[0].path).toBe('legalName');
    expect(issuesOf(merge({ legalName: 'x'.repeat(121) }))[0].path).toBe('legalName');
    expect(merge({ legalName: 'x'.repeat(120) }).ok).toBe(true);
  });

  it('allows the NTN digits and dashes only, at most 20 characters, or empty', () => {
    expect(merge({ ntn: '' }).ok).toBe(true);
    expect(merge({ ntn: '1234567-8' }).ok).toBe(true);
    expect(merge({ ntn: '1'.repeat(20) }).ok).toBe(true);
    expect(issuesOf(merge({ ntn: '1'.repeat(21) }))[0].path).toBe('ntn');
    expect(issuesOf(merge({ ntn: 'ABC123' }))[0].path).toBe('ntn');
    expect(issuesOf(merge({ ntn: '123 456' }))[0].path).toBe('ntn');
  });

  it('limits the SECP number, phone, address and postal address', () => {
    expect(merge({ secpNumber: 'x'.repeat(30) }).ok).toBe(true);
    expect(issuesOf(merge({ secpNumber: 'x'.repeat(31) }))[0].path).toBe('secpNumber');
    expect(issuesOf(merge({ secpNumber: '<script>' }))[0].path).toBe('secpNumber');
    expect(issuesOf(merge({ phone: 'call me' }))[0].path).toBe('phone');
    expect(issuesOf(merge({ phone: '1'.repeat(31) }))[0].path).toBe('phone');
    expect(merge({ address: 'x'.repeat(300) }).ok).toBe(true);
    expect(issuesOf(merge({ address: 'x'.repeat(301) }))[0].path).toBe('address');
    expect(issuesOf(merge({ outreachPostalAddress: 'x'.repeat(301) }))[0].path).toBe('outreachPostalAddress');
  });

  it('refuses a line break or a control character in a one-line field', () => {
    expect(issuesOf(merge({ address: 'Line 1\nLine 2' }))[0].path).toBe('address');
    expect(issuesOf(merge({ tradingName: 'Aceva\u0000' }))[0].path).toBe('tradingName');
    expect(issuesOf(merge({ outreachPostalAddress: 'a\tb' }))[0].path).toBe('outreachPostalAddress');
  });

  it('takes a web address and an email domain, and refuses anything else', () => {
    for (const ok of ['', 'acevatech.com', 'www.acevatech.com', 'http://acevatech.com', 'https://acevatech.com/about']) expect(merge({ website: ok }).ok, ok).toBe(true);
    for (const bad of ['javascript:alert(1)', 'acevatech', 'https://', 'ftp://acevatech.com', 'a b.com', 'https://x.com/<script>', 'x'.repeat(101)]) expect(merge({ website: bad }).ok, bad).toBe(false);
    for (const ok of ['', 'acevatech.com', 'mail.acevatech.com']) expect(merge({ emailDomain: ok }).ok, ok).toBe(true);
    for (const bad of ['@acevatech.com', 'user@acevatech.com', 'acevatech', 'https://acevatech.com']) expect(merge({ emailDomain: bad }).ok, bad).toBe(false);
  });

  it('refuses a field that is not a string', () => {
    expect(merge({ legalName: 5 }).ok).toBe(false);
    expect(merge({ ntn: null }).ok).toBe(false);
  });
});

describe('alert-rules', () => {
  const merge = (patch: Record<string, unknown>) => mergeSection('alert-rules', { ...ALERT_RULES_DEFAULTS }, patch);

  it('accepts a change of each Module 4 field', () => {
    expect(valuesOf(merge({ newDevice: false, outsideFrom: '21:30', outsideTo: '06:00', largeExportRows: 1000, salaryViewsPerHour: 3, financeAttempts: 5 }))).toMatchObject({
      newDevice: false, outsideFrom: '21:30', outsideTo: '06:00', largeExportRows: 1000, salaryViewsPerHour: 3, financeAttempts: 5, newCity: true,
    });
  });

  it('refuses a clock time that is not one (25:00, 7:00, 20:60)', () => {
    for (const bad of ['25:00', '7:00', '20:60', '24:00', 'late', '']) {
      expect(issuesOf(merge({ outsideFrom: bad }))[0].path, bad).toBe('outsideFrom');
      expect(issuesOf(merge({ outsideTo: bad }))[0].path, bad).toBe('outsideTo');
    }
    expect(merge({ outsideFrom: '00:00', outsideTo: '23:59' }).ok).toBe(true);
  });

  it('refuses a threshold of 0, a fraction, a negative and a huge one', () => {
    for (const field of ['largeExportRows', 'salaryViewsPerHour', 'financeAttempts']) {
      expect(issuesOf(merge({ [field]: 0 }))[0].path, field).toBe(field);
      expect(issuesOf(merge({ [field]: 1.5 }))[0].path, field).toBe(field);
      expect(issuesOf(merge({ [field]: -3 }))[0].path, field).toBe(field);
      expect(issuesOf(merge({ [field]: '5' }))[0].path, field).toBe(field);
    }
    expect(issuesOf(merge({ largeExportRows: 1_000_001 }))[0].path).toBe('largeExportRows');
    expect(issuesOf(merge({ salaryViewsPerHour: 1001 }))[0].path).toBe('salaryViewsPerHour');
    expect(merge({ largeExportRows: 1_000_000, salaryViewsPerHour: 1000, financeAttempts: 1000 }).ok).toBe(true);
  });

  it('refuses the thresholds of the sales tool alerts: Module 16 owns them in its own settings (one place for each value)', () => {
    for (const patch of [{ syncFailingMinutes: 120 }, { creditsBelow: 0 }, { bounceRatePct: 2.5 }, { syncFailingMinutes: 0 }, { syncFailingMinutes: 1441 }, { creditsBelow: -1 }, { bounceRatePct: 101 }, { bounceRatePct: -0.1 }]) {
      const result = merge(patch);
      expect(result.ok, JSON.stringify(patch)).toBe(false);
      expect(issuesOf(result), JSON.stringify(patch)).toEqual([expect.objectContaining({ path: Object.keys(patch)[0], code: 'unknown_key' })]);
    }
    for (const key of ['syncFailingMinutes', 'creditsBelow', 'bounceRatePct']) {
      expect(Object.keys(alertRulesSectionSchema.shape), key).not.toContain(key);
      expect(STORED_SECTION_FIELDS['alert-rules'], key).not.toContain(key);
    }
  });

  it('is built from the Module 4 schema: the screen and the alert code cannot disagree', () => {
    expect(alertRuleSettingsSchema.safeParse(valuesOf(merge({ largeExportRows: 750 }))).success).toBe(true);
    for (const key of Object.keys(alertRuleSettingsSchema.shape)) expect(Object.keys(alertRulesSectionSchema.shape), key).toContain(key);
    // a value the Module 4 schema refuses is refused here too
    for (const [field, bad] of [['outsideFrom', '25:00'], ['largeExportRows', 0], ['salaryViewsPerHour', 0], ['financeAttempts', 0], ['newDevice', 'yes']] as const) {
      expect(alertRuleSettingsSchema.safeParse({ ...ALERT_RULE_DEFAULTS, [field]: bad }).success, field).toBe(false);
      expect(merge({ [field]: bad }).ok, field).toBe(false);
    }
  });

  it('accepts the stored row as Module 4 writes it today', () => {
    expect(alertRulesSectionSchema.safeParse({ ...ALERT_RULE_DEFAULTS }).success).toBe(true);
    expect(effectiveValues('alert-rules', { ...ALERT_RULE_DEFAULTS, largeExportRows: 900 })).toEqual({ ...ALERT_RULE_DEFAULTS, largeExportRows: 900 });
  });
});

describe('retention and its floors', () => {
  const merge = (patch: Record<string, unknown>) => mergeSection('retention', { ...RETENTION_DEFAULTS }, patch);

  it('accepts the floors and longer', () => {
    expect(merge({ sessionsYears: 1, actionsYears: 3, financeYears: 10 }).ok).toBe(true);
    expect(valuesOf(merge({ sessionsYears: 2, actionsYears: 5, financeYears: 12 }))).toEqual({ sessionsYears: 2, actionsYears: 5, financeYears: 12 });
  });

  it.each([
    ['sessionsYears', 0, 1],
    ['actionsYears', 2, 3],
    ['actionsYears', 0, 3],
    ['financeYears', 9, 10],
    ['financeYears', 1, 10],
  ] as const)('refuses %s = %i: below the floor of %i years', (field, value, floor) => {
    const issues = issuesOf(merge({ [field]: value }));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ path: field, code: 'below_policy_floor', floor });
  });

  it('refuses every field below its floor at once', () => {
    const issues = issuesOf(merge({ sessionsYears: 0, actionsYears: 1, financeYears: 5 }));
    expect(issues.map((i) => i.path).sort()).toEqual(['actionsYears', 'financeYears', 'sessionsYears']);
    expect(issues.every((i) => i.code === 'below_policy_floor')).toBe(true);
  });

  it('refuses a negative, a fraction, text and an absurd number', () => {
    expect(merge({ financeYears: -10 }).ok).toBe(false);
    expect(merge({ financeYears: 10.5 }).ok).toBe(false);
    expect(merge({ financeYears: '10' }).ok).toBe(false);
    expect(merge({ financeYears: 101 }).ok).toBe(false);
    expect(merge({ financeYears: 100 }).ok).toBe(true);
  });

  it('lists the violations without validating anything else', () => {
    expect(retentionFloorViolations({ sessionsYears: 0, actionsYears: 2, financeYears: 10 })).toEqual([
      { field: 'sessionsYears', floor: 1, value: 0 },
      { field: 'actionsYears', floor: 3, value: 2 },
    ]);
    expect(retentionFloorViolations({})).toEqual([]);
    expect(retentionFloorViolations({ financeYears: 'x' })).toEqual([]);
  });

  it('keeps the fields that later modules add to a stored row', () => {
    const values = valuesOf(mergeSection('retention', { ...RETENTION_DEFAULTS, rawSyncDays: 30, filesMonths: 36 }, { actionsYears: 4 }));
    expect(values).toEqual({ sessionsYears: 1, actionsYears: 4, financeYears: 10, rawSyncDays: 30, filesMonths: 36 });
  });

  it('refuses a stored value below a floor even when the patch does not touch it (a bad row cannot be saved over)', () => {
    expect(issuesOf(mergeSection('retention', { sessionsYears: 1, actionsYears: 3, financeYears: 5 }, { sessionsYears: 2 }))[0]).toMatchObject({ path: 'financeYears', code: 'below_policy_floor' });
    expect(retentionSectionSchema.safeParse({ sessionsYears: 1, actionsYears: 3, financeYears: 10 }).success).toBe(true);
  });
});

describe('mergeSection', () => {
  it('refuses a key the section does not have (the whole patch is refused)', () => {
    const issues = issuesOf(mergeSection('company', { ...COMPANY_DEFAULTS }, { legalName: 'Aceva Tech', colour: 'red', logo: 'x' }));
    expect(issues.map((i) => i.path).sort()).toEqual(['colour', 'logo']);
    expect(issues.every((i) => i.code === 'unknown_key')).toBe(true);
  });

  it('refuses keys that could pollute the prototype', () => {
    const polluted = JSON.parse('{"__proto__": {"x": 1}, "constructor": 1}') as Record<string, unknown>;
    expect(issuesOf(mergeSection('company', { ...COMPANY_DEFAULTS }, polluted)).map((i) => i.path).sort()).toEqual(['__proto__', 'constructor']);
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it('never changes its inputs and returns a new object', () => {
    const current = { ...COMPANY_DEFAULTS };
    const patch = { legalName: 'Aceva Tech' };
    const result = valuesOf(mergeSection('company', current, patch));
    expect(current.legalName).toBe('Aceva (Private) Limited');
    expect(patch).toEqual({ legalName: 'Aceva Tech' });
    expect(result).not.toBe(current);
  });

  it('merges only what is patched, keeping the rest, and arrays would replace (none of the stored sections has one)', () => {
    expect(valuesOf(mergeSection('company', { ...COMPANY_DEFAULTS, ntn: '1234567-8' }, { phone: '+92 300 1234567' }))).toMatchObject({ ntn: '1234567-8', phone: '+92 300 1234567', legalName: 'Aceva (Private) Limited' });
  });

  it('reports a bad value with the path of the field', () => {
    expect(issuesOf(mergeSection('company', { ...COMPANY_DEFAULTS }, { phone: 'abc' }))).toEqual([expect.objectContaining({ path: 'phone', code: 'invalid' })]);
  });
});

describe('effectiveValues', () => {
  it('gives the defaults when nothing is stored', () => {
    expect(effectiveValues('retention', null)).toEqual(RETENTION_DEFAULTS);
    expect(effectiveValues('company', undefined)).toEqual(COMPANY_DEFAULTS);
  });

  it('puts the stored values on top of the defaults', () => {
    expect(effectiveValues('retention', { financeYears: 12 })).toEqual({ sessionsYears: 1, actionsYears: 3, financeYears: 12 });
  });

  it('falls back to the defaults when the stored row is not valid, as the readers do', () => {
    expect(effectiveValues('retention', { financeYears: 3 })).toEqual(RETENTION_DEFAULTS);
    expect(effectiveValues('company', { legalName: 5 })).toEqual(COMPANY_DEFAULTS);
    expect(effectiveValues('retention', ['x'] as unknown as Record<string, unknown>)).toEqual(RETENTION_DEFAULTS);
  });

  it('does not share the defaults object', () => {
    const a = effectiveValues('retention', null);
    a.financeYears = 99;
    expect(RETENTION_DEFAULTS.financeYears).toBe(10);
    expect(effectiveValues('retention', null).financeYears).toBe(10);
  });
});

describe('the PATCH body', () => {
  const body = (over: Record<string, unknown> = {}) => ({ reason: 'Changed after the review', version: 2, value: { financeYears: 12 }, ...over });

  it('accepts reason, version and value', () => {
    expect(settingsPatchBodySchema.safeParse(body()).success).toBe(true);
    expect(settingsPatchBodySchema.safeParse(body({ version: 0 })).success).toBe(true);
  });

  it('wants a reason of 5 to 500 characters (trimmed)', () => {
    expect(settingsPatchBodySchema.safeParse(body({ reason: '1234' })).success).toBe(false);
    expect(settingsPatchBodySchema.safeParse(body({ reason: '12345' })).success).toBe(true);
    expect(settingsPatchBodySchema.safeParse(body({ reason: '  ab  ' })).success).toBe(false);
    expect(settingsPatchBodySchema.safeParse(body({ reason: 'x'.repeat(500) })).success).toBe(true);
    expect(settingsPatchBodySchema.safeParse(body({ reason: 'x'.repeat(501) })).success).toBe(false);
    expect(settingsPatchBodySchema.safeParse(body({ reason: undefined })).success).toBe(false);
    expect(settingsPatchBodySchema.parse(body({ reason: '  spaced out reason  ' })).reason).toBe('spaced out reason');
  });

  it('wants a whole version from 0', () => {
    for (const bad of [-1, 1.5, '2', null, undefined, Number.NaN]) expect(settingsPatchBodySchema.safeParse(body({ version: bad })).success, String(bad)).toBe(false);
  });

  it('wants a non-empty object of values, at most 8 KB', () => {
    expect(settingsPatchBodySchema.safeParse(body({ value: {} })).success).toBe(false);
    expect(settingsPatchBodySchema.safeParse(body({ value: [1] })).success).toBe(false);
    expect(settingsPatchBodySchema.safeParse(body({ value: 'x' })).success).toBe(false);
    expect(settingsPatchBodySchema.safeParse(body({ value: undefined })).success).toBe(false);
    expect(settingsPatchBodySchema.safeParse(body({ value: { note: 'x'.repeat(9000) } })).success).toBe(false);
  });

  it('refuses unknown properties of the body', () => {
    expect(settingsPatchBodySchema.safeParse(body({ values: { financeYears: 12 } })).success).toBe(false);
    expect(settingsPatchBodySchema.safeParse({ ...body(), extra: 1 }).success).toBe(false);
  });
});

describe('every stored schema is a loose object over the same fields', () => {
  it('keeps unknown keys of a stored row when it is read back', () => {
    expect(companySectionSchema.parse({ ...COMPANY_DEFAULTS, futureField: 1 })).toMatchObject({ futureField: 1 });
    expect(retentionSectionSchema.parse({ ...RETENTION_DEFAULTS, rawSyncDays: 30 })).toMatchObject({ rawSyncDays: 30 });
  });
});
