import { describe, expect, it } from 'vitest';
import { DUTY_SEEDS, ROLE_SEEDS } from '../../../prisma/permission-catalogue';
import { planSettingsPatch, type PatchDecision, type PatchPlan, type PatchRefusal } from './settings-patch';
import { ALERT_RULES_DEFAULTS, COMPANY_DEFAULTS, RETENTION_DEFAULTS } from './settings-schemas';
import { SETTINGS_SECTION_KEYS, VIEW_ONLY_MESSAGE } from './settings-registry';

const persona = (role: string, duties: string[] = []): Set<string> =>
  new Set([...ROLE_SEEDS.find((r) => r.key === role)!.permissions, ...duties.flatMap((d) => DUTY_SEEDS.find((x) => x.key === d)!.permissions)]);
const director = persona('director', ['hr', 'sales_manager']);
const owner = persona('owner');
const cto = persona('cto');
const finance = persona('finance', ['finance']);
const sales = persona('sales');
const developer = persona('employee');

const body = (value: Record<string, unknown>, over: Record<string, unknown> = {}) => ({ reason: 'Raised after the October review', version: 0, value, ...over });

const plan = (d: PatchDecision): PatchPlan => {
  if (!d.ok) throw new Error(`expected a plan, got ${JSON.stringify(d)}`);
  return d;
};
const refusal = (d: PatchDecision): PatchRefusal => {
  if (d.ok) throw new Error('expected a refusal');
  return d;
};

describe('the Director changes a stored section', () => {
  it('plans the first save: version 0 to 1, defaults under the change, one audit row without secrets', () => {
    const p = plan(planSettingsPatch({ permissions: director, section: 'alert-rules', body: body({ largeExportRows: 800 }), stored: null }));
    expect(p).toMatchObject({ ok: true, section: 'alert-rules', fromVersion: 0, nextVersion: 1, requiresStepUp: true }); // starred: security review M1
    expect(p.before).toEqual(ALERT_RULES_DEFAULTS);
    expect(p.after).toEqual({ ...ALERT_RULES_DEFAULTS, largeExportRows: 800 });
    expect(p.diff.changed).toEqual(['largeExportRows']);
    expect(p.audit).toEqual({
      action: 'settings.alert_rules.changed',
      targetType: 'settings',
      targetId: 'alert-rules',
      reason: 'Raised after the October review',
      details: { before: { largeExportRows: 500 }, after: { largeExportRows: 800 }, version: 1 },
    });
  });

  it('plans the next save from a stored row: version 1 to 2', () => {
    const stored = { values: { ...ALERT_RULES_DEFAULTS, largeExportRows: 800 }, version: 1 };
    const p = plan(planSettingsPatch({ permissions: director, section: 'alert-rules', body: body({ largeExportRows: 900, newCity: false }, { version: 1 }), stored }));
    expect(p.fromVersion).toBe(1);
    expect(p.nextVersion).toBe(2);
    expect(p.before.largeExportRows).toBe(800);
    expect(p.after).toMatchObject({ largeExportRows: 900, newCity: false });
    expect(p.audit.details).toEqual({ before: { largeExportRows: 800, newCity: true }, after: { largeExportRows: 900, newCity: false }, version: 2 });
  });

  it('works for company and retention, with the audit action of each', () => {
    const company = plan(planSettingsPatch({ permissions: director, section: 'company', body: body({ phone: '+92 25 4711 200' }), stored: null }));
    expect(company.audit.action).toBe('settings.company.changed');
    expect(company.audit.targetId).toBe('company');
    expect(company.after).toEqual({ ...COMPANY_DEFAULTS, phone: '+92 25 4711 200' });
    const retention = plan(planSettingsPatch({ permissions: director, section: 'retention', body: body({ financeYears: 12 }), stored: null }));
    expect(retention.audit.action).toBe('settings.retention.changed');
    expect(retention.after).toEqual({ ...RETENTION_DEFAULTS, financeYears: 12 });
  });

  it('trims the reason and keeps the fields that later modules added to a stored row', () => {
    const stored = { values: { ...RETENTION_DEFAULTS, rawSyncDays: 30 }, version: 4 };
    const p = plan(planSettingsPatch({ permissions: director, section: 'retention', body: body({ actionsYears: 5 }, { version: 4, reason: '  Longer cover for audits  ' }), stored }));
    expect(p.audit.reason).toBe('Longer cover for audits');
    expect(p.after).toEqual({ sessionsYears: 1, actionsYears: 5, financeYears: 10, rawSyncDays: 30 });
    expect(p.audit.details.before).toEqual({ actionsYears: 3 });
  });

  it('starts from the defaults when the stored row is no longer valid', () => {
    const p = plan(planSettingsPatch({ permissions: director, section: 'retention', body: body({ actionsYears: 4 }, { version: 2 }), stored: { values: { financeYears: 1 }, version: 2 } }));
    expect(p.before).toEqual(RETENTION_DEFAULTS);
  });

  it('never changes the stored row it was given', () => {
    const stored = { values: { ...ALERT_RULES_DEFAULTS }, version: 1 };
    const copy = structuredClone(stored);
    plan(planSettingsPatch({ permissions: director, section: 'alert-rules', body: body({ financeAttempts: 9 }, { version: 1 }), stored }));
    expect(stored).toEqual(copy);
  });
});

describe('who is refused, and with what', () => {
  const attempt = (permissions: Set<string>, section: string) => refusal(planSettingsPatch({ permissions, section, body: body({ legalName: 'x' }), stored: null }));

  it('answers the Owner and the CTO with 403 and the view-only sentence', () => {
    for (const p of [owner, cto]) {
      expect(attempt(p, 'company')).toEqual({ ok: false, status: 403, code: 'view_only', message: VIEW_ONLY_MESSAGE });
      expect(attempt(p, 'alert-rules')).toMatchObject({ status: 403, code: 'view_only' });
    }
  });

  it('answers Finance, Sales and a developer with 404, the same answer as for an unknown section', () => {
    const notFound = { ok: false, status: 404, code: 'not_found', message: 'Settings section not found' };
    for (const p of [finance, sales, developer]) {
      expect(attempt(p, 'company')).toEqual(notFound);
      expect(attempt(p, 'approval-limits')).toEqual(notFound);
    }
    expect(attempt(director, 'nonsense')).toEqual(notFound);
    expect(attempt(cto, 'approval-limits')).toEqual(notFound); // a gated section the CTO may not view
    expect(attempt(cto, 'sales')).toEqual(notFound);
  });

  it('answers 409 edit_in_module for a linked or deferred section and 409 read_only_section for the security view', () => {
    expect(attempt(director, 'holidays')).toMatchObject({ status: 409, code: 'edit_in_module', linkedTo: { module: 'M7' } });
    expect(attempt(director, 'approval-limits')).toMatchObject({ status: 409, code: 'edit_in_module', linkedTo: { module: 'M9' } });
    expect(attempt(director, 'sales')).toMatchObject({ status: 409, code: 'edit_in_module' });
    expect(attempt(director, 'security')).toMatchObject({ status: 409, code: 'read_only_section' });
  });

  it('refuses every section that is not stored, for the Director', () => {
    for (const key of SETTINGS_SECTION_KEYS.filter((k) => !['company', 'alert-rules', 'retention'].includes(k))) {
      expect(attempt(director, key).status, key).toBe(409);
    }
  });
});

describe('the body', () => {
  const run = (b: unknown) => refusal(planSettingsPatch({ permissions: director, section: 'company', body: b, stored: null }));
  const paths = (r: PatchRefusal) => (r.code === 'validation_failed' ? r.issues.map((i) => i.path).sort() : []);

  it('wants a reason of at least 5 characters, a version and a value', () => {
    expect(run(body({ phone: '1' }, { reason: 'ab' })).code).toBe('validation_failed');
    expect(paths(run(body({ phone: '1' }, { reason: 'ab' })))).toEqual(['reason']);
    expect(paths(run({ reason: 'Good enough reason', value: { phone: '1' } }))).toEqual(['version']);
    expect(paths(run({ reason: 'Good enough reason', version: 0 }))).toEqual(['value']);
    expect(paths(run(body({}, {})))).toEqual(['value']);
  });

  it('refuses a body that is not an object, and a property it does not know', () => {
    expect(run(null).code).toBe('validation_failed');
    expect(run('text').code).toBe('validation_failed');
    expect(paths(run({ ...body({ phone: '1' }), values: { phone: '2' } }))).toEqual(['values']);
  });

  it('refuses a field the section does not have, and a bad value, at once', () => {
    const r = run(body({ colour: 'red', phone: 'abc' }));
    expect(r.code).toBe('validation_failed');
    if (r.code === 'validation_failed') expect(r.issues.map((i) => [i.path, i.code]).sort()).toEqual([['colour', 'unknown_key']]);
    const bad = run(body({ phone: 'abc', legalName: 'x' }));
    if (bad.code === 'validation_failed') expect(bad.issues.map((i) => i.path).sort()).toEqual(['legalName', 'phone']);
  });

  it('refuses retention below a plan floor with below_policy_floor and the field', () => {
    const r = refusal(planSettingsPatch({ permissions: director, section: 'retention', body: body({ financeYears: 9, actionsYears: 2 }), stored: null }));
    expect(r.status).toBe(400);
    if (r.code !== 'validation_failed') throw new Error('expected validation_failed');
    expect(r.issues.map((i) => [i.path, i.code, i.floor]).sort()).toEqual([
      ['actionsYears', 'below_policy_floor', 3],
      ['financeYears', 'below_policy_floor', 10],
    ]);
  });

  it('refuses a patch that changes nothing, writes no audit row and gives no new version', () => {
    const r = refusal(planSettingsPatch({ permissions: director, section: 'retention', body: body({ financeYears: 10 }), stored: null }));
    expect(r).toEqual({ ok: false, status: 400, code: 'nothing_changed', message: 'Nothing was changed' });
  });
});

describe('versions', () => {
  const stored = { values: { ...RETENTION_DEFAULTS, financeYears: 12 }, version: 3 };

  it('answers an old version with 409 version_conflict and the stored version and values', () => {
    const r = refusal(planSettingsPatch({ permissions: director, section: 'retention', body: body({ actionsYears: 5 }, { version: 2 }), stored }));
    expect(r).toMatchObject({ ok: false, status: 409, code: 'version_conflict', currentVersion: 3, currentValues: { sessionsYears: 1, actionsYears: 3, financeYears: 12 } });
  });

  it('answers a first save made when a row already exists as a conflict', () => {
    expect(refusal(planSettingsPatch({ permissions: director, section: 'retention', body: body({ actionsYears: 5 }, { version: 0 }), stored }))).toMatchObject({ code: 'version_conflict', currentVersion: 3 });
  });

  it('two people who both read version 3: the first plan wins, the second is a conflict', () => {
    const first = plan(planSettingsPatch({ permissions: director, section: 'retention', body: body({ actionsYears: 5 }, { version: 3 }), stored }));
    const afterFirst = { values: first.after, version: first.nextVersion };
    const second = refusal(planSettingsPatch({ permissions: director, section: 'retention', body: body({ sessionsYears: 2 }, { version: 3 }), stored: afterFirst }));
    expect(second).toMatchObject({ code: 'version_conflict', currentVersion: 4, currentValues: { actionsYears: 5 } });
  });
});

describe('the order of the checks', () => {
  const stored = { values: { ...RETENTION_DEFAULTS }, version: 3 };

  it('permission before body: an Owner with a broken body gets 403, a finance person 404', () => {
    expect(refusal(planSettingsPatch({ permissions: owner, section: 'retention', body: { nope: 1 }, stored })).status).toBe(403);
    expect(refusal(planSettingsPatch({ permissions: finance, section: 'retention', body: { nope: 1 }, stored })).status).toBe(404);
  });

  it('section kind before body: a linked section with a broken body is a 409, not a 400', () => {
    expect(refusal(planSettingsPatch({ permissions: director, section: 'holidays', body: { nope: 1 }, stored })).status).toBe(409);
  });

  it('body before version: a broken body with the wrong version is a 400', () => {
    expect(refusal(planSettingsPatch({ permissions: director, section: 'retention', body: { reason: 'x', version: 0, value: { financeYears: 12 } }, stored })).status).toBe(400);
  });

  it('version before values: the wrong version with a value below a floor is a 409', () => {
    expect(refusal(planSettingsPatch({ permissions: director, section: 'retention', body: body({ financeYears: 1 }, { version: 1 }), stored })).code).toBe('version_conflict');
  });

  it('values before "nothing changed": a value that is invalid is a 400 validation_failed', () => {
    expect(refusal(planSettingsPatch({ permissions: director, section: 'retention', body: body({ financeYears: 1 }, { version: 3 }), stored })).code).toBe('validation_failed');
  });

  it('the version is checked before "nothing changed": an old version with an identical value is a conflict', () => {
    expect(refusal(planSettingsPatch({ permissions: director, section: 'retention', body: body({ financeYears: 10 }, { version: 2 }), stored })).code).toBe('version_conflict');
  });
});

describe('the audit row holds no secrets', () => {
  it('writes only the changed fields and the new version', () => {
    const p = plan(planSettingsPatch({ permissions: director, section: 'company', body: body({ address: 'House 12, Block B, Dadu', phone: '+92 25 4711 200' }), stored: null }));
    expect(Object.keys(p.audit.details).sort()).toEqual(['after', 'before', 'version']);
    expect(p.audit.details.before).toEqual({ address: '', phone: '' });
    expect(p.audit.details.after).toEqual({ address: 'House 12, Block B, Dadu', phone: '+92 25 4711 200' });
    expect(p.audit.details.version).toBe(1);
  });
});
