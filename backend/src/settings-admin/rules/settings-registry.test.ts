import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { DUTY_SEEDS, PERMISSION_KEYS, ROLE_SEEDS } from '../../../prisma/permission-catalogue';
import { isKnownAction } from '../../audit/rules/audit-classify';
import {
  SETTINGS_ERROR_CODES,
  SETTINGS_SECTIONS,
  SETTINGS_SECTION_KEYS,
  STORED_SECTION_KEYS,
  VIEW_ONLY_MESSAGE,
  decideEdit,
  getSection,
  isStoredSection,
  resolveSectionAccess,
  sectionVisibleTo,
  settingsAuditAction,
  settingsHistoryFilter,
  settingsIndexFor,
  type SettingsSectionKey,
} from './settings-registry';

/** The frontend's own list of sections (frontend/src/features/system/logic.ts), compiled in memory: it imports types only. */
interface FrontendSection {
  key: string;
  label: string;
  group: string;
  protected?: boolean;
  viewPermission?: string | string[];
}
function loadFrontendSections(): FrontendSection[] {
  const file = resolve(process.cwd(), '../frontend/src/features/system/logic.ts');
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const module = { exports: {} as Record<string, unknown> };
  const noImports = (name: string): never => {
    throw new Error(`frontend logic.ts must not import runtime code (it imports ${name})`);
  };
  new Function('module', 'exports', 'require', outputText)(module, module.exports, noImports);
  return (module.exports as { SECTIONS: FrontendSection[] }).SECTIONS;
}
const frontend = loadFrontendSections();

const persona = (role: string, duties: string[] = []): Set<string> =>
  new Set([...ROLE_SEEDS.find((r) => r.key === role)!.permissions, ...duties.flatMap((d) => DUTY_SEEDS.find((x) => x.key === d)!.permissions)]);
const owner = persona('owner');
const director = persona('director', ['hr', 'sales_manager']);
const cto = persona('cto');
const finance = persona('finance', ['finance']);
const sales = persona('sales');
const developer = persona('employee');

const keysSeenBy = (perms: Set<string>): string[] => SETTINGS_SECTIONS.filter((s) => sectionVisibleTo(perms, s)).map((s) => s.key);

describe('the registry', () => {
  it('has the 18 sections of the Settings screen, in the order of the screen', () => {
    expect(SETTINGS_SECTION_KEYS).toHaveLength(18);
    expect(new Set(SETTINGS_SECTION_KEYS).size).toBe(18);
    expect(SETTINGS_SECTIONS.map((s) => s.key)).toEqual([...SETTINGS_SECTION_KEYS]);
    expect(frontend.map((s) => s.key)).toEqual([...SETTINGS_SECTION_KEYS]);
  });

  it('agrees with the frontend on label, group and star (protected)', () => {
    for (const f of frontend) {
      const s = getSection(f.key)!;
      expect({ key: s.key, label: s.label, group: s.group, starred: s.starred }, f.key).toEqual({ key: f.key, label: f.label, group: f.group, starred: f.protected === true });
    }
  });

  it('agrees with the frontend on who may view a section, except two deliberate additions', () => {
    const wider: Record<string, string[]> = { sales: ['sales.all'], backups: ['backup.view'] };
    for (const f of frontend) {
      const s = getSection(f.key)!;
      const theirs = f.viewPermission === undefined ? [] : Array.isArray(f.viewPermission) ? f.viewPermission : [f.viewPermission];
      const expected = [...new Set([...theirs, ...(wider[f.key] ?? [])])]; // the screen may name an addition itself
      expect([...s.viewPermission].sort(), f.key).toEqual(expected.sort());
    }
  });

  it('only names permissions that exist', () => {
    for (const s of SETTINGS_SECTIONS) for (const p of s.viewPermission) expect(PERMISSION_KEYS, `${s.key}: ${p}`).toContain(p);
  });

  it('has the kinds of the design', () => {
    const kind = (k: string) => getSection(k)!.kind;
    for (const k of ['company', 'alert-rules', 'retention']) expect(kind(k), k).toBe('stored');
    expect(kind('security')).toBe('view');
    for (const k of ['schedule', 'holidays', 'leave-types', 'task-sizes', 'score-weights', 'approval-limits', 'finance-year', 'currencies', 'chart-of-accounts', 'account-roles', 'tax-slabs', 'backups', 'sales', 'sales-tools']) {
      expect(kind(k), k).toBe('linked');
    }
    // Modules 15 and 16 are built: no section waits for a later module
    expect(SETTINGS_SECTIONS.filter((s) => s.kind === 'deferred')).toEqual([]);
    expect([...STORED_SECTION_KEYS]).toEqual(['company', 'alert-rules', 'retention']);
    expect(isStoredSection('company')).toBe(true);
    expect(isStoredSection('security')).toBe(false);
    expect(isStoredSection('nonsense')).toBe(false);
  });

  it('stars the approval rules, the password and session rules and the alert rules', () => {
    expect(SETTINGS_SECTIONS.filter((s) => s.starred).map((s) => s.key)).toEqual(['approval-limits', 'account-roles', 'security', 'alert-rules']);
  });

  it('asks the Director to confirm again for the alert rules, and for no other stored section', () => {
    for (const k of STORED_SECTION_KEYS) expect(decideEdit(director, k), k).toMatchObject({ ok: true, requiresStepUp: k === 'alert-rules' });
  });

  it('says where every linked and deferred section lives, and nothing for the others', () => {
    for (const s of SETTINGS_SECTIONS) {
      if (s.kind === 'linked' || s.kind === 'deferred') {
        expect(s.linkedTo, s.key).toBeDefined();
        expect(s.linkedTo!.module, s.key).toMatch(/^M\d+$/);
        expect(s.linkedTo!.screen, s.key).toMatch(/^\//);
        for (const e of s.linkedTo!.endpoints) expect(e, s.key).toMatch(/^\/[a-z-]+(\/[a-z-]+)*$/);
        if (s.kind === 'linked') expect(s.linkedTo!.endpoints.length, s.key).toBeGreaterThan(0);
      } else expect(s.linkedTo, s.key).toBeUndefined();
    }
    expect(getSection('schedule')!.linkedTo).toEqual({ module: 'M7', endpoints: ['/settings/work-schedule', '/settings/office-networks'], screen: '/settings?section=schedule' });
    expect(getSection('approval-limits')!.linkedTo!.endpoints).toEqual(['/settings/finance']);
    expect(getSection('finance-year')!.linkedTo!.endpoints).toEqual(['/settings/finance']);
    expect(getSection('task-sizes')!.linkedTo!.module).toBe('M5');
    expect(getSection('score-weights')!.linkedTo!.module).toBe('M6');
    expect(getSection('tax-slabs')!.linkedTo!.module).toBe('M8');
    expect(getSection('chart-of-accounts')!.linkedTo!.screen).toBe('/finance/accounts');
    expect(getSection('sales')!.linkedTo).toEqual({ module: 'M15', endpoints: ['/settings/modules/sales'], screen: '/settings?section=sales' });
    expect(getSection('sales-tools')!.linkedTo).toEqual({ module: 'M16', endpoints: ['/settings/modules/integrations'], screen: '/integrations' });
  });

  it('answers undefined for an unknown key', () => {
    expect(getSection('nonsense')).toBeUndefined();
    expect(getSection('__proto__')).toBeUndefined();
    expect(getSection('constructor')).toBeUndefined();
    expect(getSection('')).toBeUndefined();
  });
});

describe('who sees which section (RECONCILIATION A.8)', () => {
  it('shows the Owner and the Director all 18 sections', () => {
    expect(keysSeenBy(owner)).toEqual([...SETTINGS_SECTION_KEYS]);
    expect(keysSeenBy(director)).toEqual([...SETTINGS_SECTION_KEYS]);
  });

  it('hides the finance and sales sections from the CTO and shows the rest', () => {
    expect(keysSeenBy(cto)).toEqual(['company', 'schedule', 'holidays', 'leave-types', 'task-sizes', 'score-weights', 'security', 'alert-rules', 'retention', 'backups', 'sales-tools']);
    for (const k of ['approval-limits', 'currencies', 'finance-year', 'chart-of-accounts', 'tax-slabs', 'sales']) expect(sectionVisibleTo(cto, k), k).toBe(false);
  });

  it('shows Finance, Sales and developers nothing: they do not hold settings.view', () => {
    for (const p of [finance, sales, developer]) expect(keysSeenBy(p)).toEqual([]);
  });

  it('is a 404, never a 403, for no settings.view, an unknown section and a gated section', () => {
    expect(resolveSectionAccess(finance, 'company')).toEqual({ ok: false, status: 404, reason: 'no_settings_view' });
    expect(resolveSectionAccess(finance, 'approval-limits')).toEqual({ ok: false, status: 404, reason: 'no_settings_view' });
    expect(resolveSectionAccess(owner, 'nonsense')).toEqual({ ok: false, status: 404, reason: 'unknown_section' });
    expect(resolveSectionAccess(cto, 'approval-limits')).toEqual({ ok: false, status: 404, reason: 'section_gated' });
    expect(resolveSectionAccess(cto, 'sales')).toEqual({ ok: false, status: 404, reason: 'section_gated' });
    const ok = resolveSectionAccess(director, 'alert-rules');
    expect(ok.ok).toBe(true);
  });

  it('checks settings.view even for an unknown key (so the answer never depends on the key)', () => {
    expect(resolveSectionAccess(developer, 'nonsense')).toEqual({ ok: false, status: 404, reason: 'no_settings_view' });
  });

  it('accepts the section object or its key', () => {
    expect(sectionVisibleTo(owner, getSection('company')!)).toBe(true);
    expect(sectionVisibleTo(owner, 'company')).toBe(true);
    expect(sectionVisibleTo(owner, 'nonsense')).toBe(false);
  });

  it('gives each gated section to the people who hold one of its permissions (with settings.view)', () => {
    const base = ['settings.view'];
    expect(sectionVisibleTo([...base, 'finance.view'], 'currencies')).toBe(true);
    expect(sectionVisibleTo([...base, 'payroll.view'], 'tax-slabs')).toBe(true);
    expect(sectionVisibleTo([...base, 'payroll.view'], 'currencies')).toBe(false);
    expect(sectionVisibleTo([...base, 'sales.targets'], 'sales')).toBe(true);
    expect(sectionVisibleTo([...base, 'sales.all'], 'sales')).toBe(true);
    expect(sectionVisibleTo([...base, 'sales.own'], 'sales')).toBe(false);
    expect(sectionVisibleTo([...base, 'integrations.view'], 'sales-tools')).toBe(true);
    expect(sectionVisibleTo([...base, 'backup.view'], 'backups')).toBe(true);
    expect(sectionVisibleTo(base, 'backups')).toBe(false);
    expect(sectionVisibleTo(['finance.view'], 'currencies')).toBe(false); // no settings.view
    expect(sectionVisibleTo(new Set(base), 'company')).toBe(true);
  });

  it('builds the index for the caller: only what may be opened, with canEdit', () => {
    expect(settingsIndexFor(developer)).toEqual([]);
    const ctoIndex = settingsIndexFor(cto);
    expect(ctoIndex.map((i) => i.section)).toEqual(keysSeenBy(cto));
    expect(ctoIndex.every((i) => i.canEdit === false)).toBe(true);
    const ownerIndex = settingsIndexFor(owner);
    expect(ownerIndex).toHaveLength(18);
    expect(ownerIndex.every((i) => i.canEdit === false)).toBe(true);
    const directorIndex = settingsIndexFor(director);
    expect(directorIndex.filter((i) => i.canEdit).map((i) => i.section)).toEqual(['company', 'alert-rules', 'retention']);
    expect(directorIndex.find((i) => i.section === 'schedule')!.linkedTo!.module).toBe('M7');
    expect(directorIndex.find((i) => i.section === 'company')!.linkedTo).toBeUndefined();
  });
});

describe('who may change a section (decideEdit)', () => {
  it('lets the Director change a stored section, with confirm-again only for a starred one', () => {
    for (const k of STORED_SECTION_KEYS) {
      const d = decideEdit(director, k);
      expect(d.ok, k).toBe(true);
      if (d.ok) expect(d.requiresStepUp, k).toBe(getSection(k)!.starred);
    }
  });

  it('answers the Owner and the CTO with a 403 and the view-only sentence (they only view)', () => {
    for (const p of [owner, cto]) {
      for (const k of ['company', 'alert-rules', 'retention']) {
        expect(decideEdit(p, k), k).toEqual({ ok: false, status: 403, code: 'view_only', message: VIEW_ONLY_MESSAGE });
      }
    }
    expect(VIEW_ONLY_MESSAGE).toBe('View only. The Director changes settings.');
    // the Owner meets the 403 before any 409, also on a linked or read-only section
    expect(decideEdit(owner, 'approval-limits')).toMatchObject({ status: 403, code: 'view_only' });
    expect(decideEdit(owner, 'security')).toMatchObject({ status: 403, code: 'view_only' });
  });

  it('answers a caller who may not even see it with 404, before anything else', () => {
    expect(decideEdit(finance, 'company')).toMatchObject({ ok: false, status: 404, code: 'not_found', reason: 'no_settings_view' });
    expect(decideEdit(sales, 'alert-rules')).toMatchObject({ status: 404 });
    expect(decideEdit(developer, 'company')).toMatchObject({ status: 404 });
    expect(decideEdit(director, 'nonsense')).toMatchObject({ status: 404, reason: 'unknown_section' });
    expect(decideEdit(cto, 'approval-limits')).toMatchObject({ status: 404, reason: 'section_gated' });
  });

  it('answers 409 edit_in_module for a linked section, with where to go', () => {
    const d = decideEdit(director, 'holidays');
    expect(d).toMatchObject({ ok: false, status: 409, code: 'edit_in_module' });
    if (!d.ok && d.code === 'edit_in_module') {
      expect(d.linkedTo).toEqual(getSection('holidays')!.linkedTo);
      expect(d.message).toContain('M7');
    }
    for (const k of SETTINGS_SECTIONS.filter((s) => s.kind === 'linked').map((s) => s.key)) expect(decideEdit(director, k), k).toMatchObject({ status: 409, code: 'edit_in_module' });
  });

  it('answers 409 edit_in_module for the sales sections: Modules 15 and 16 own their settings', () => {
    for (const [k, module] of [['sales', 'M15'], ['sales-tools', 'M16']] as const) {
      const d = decideEdit(director, k);
      expect(d, k).toMatchObject({ ok: false, status: 409, code: 'edit_in_module' });
      if (!d.ok && d.code === 'edit_in_module') {
        expect(d.message, k).toContain(module);
        expect(d.linkedTo, k).toEqual(getSection(k)!.linkedTo);
      }
    }
  });

  it('answers 409 read_only_section for the security view', () => {
    expect(decideEdit(director, 'security')).toMatchObject({ ok: false, status: 409, code: 'read_only_section' });
  });

  it('has stable error codes', () => {
    expect(SETTINGS_ERROR_CODES).toEqual({
      viewOnly: 'view_only',
      editInModule: 'edit_in_module',
      readOnlySection: 'read_only_section',
      versionConflict: 'version_conflict',
      belowPolicyFloor: 'below_policy_floor',
      stepUpRequired: 'step_up_required',
    });
  });
});

describe('audit names and history', () => {
  it('names the audit action of a stored section with underscores', () => {
    expect(settingsAuditAction('alert-rules')).toBe('settings.alert_rules.changed');
    expect(settingsAuditAction('company')).toBe('settings.company.changed');
    expect(settingsAuditAction('retention')).toBe('settings.retention.changed');
    for (const k of STORED_SECTION_KEYS) expect(isKnownAction(settingsAuditAction(k)), k).toBe(true);
  });

  it('knows the history of every section that has one, with actions the audit table knows', () => {
    const none: SettingsSectionKey[] = ['security', 'sales', 'sales-tools'];
    for (const k of SETTINGS_SECTION_KEYS) {
      const h = settingsHistoryFilter(k);
      if (none.includes(k)) {
        expect(h, k).toBeNull();
        continue;
      }
      expect(h, k).not.toBeNull();
      expect(h!.actions.length, k).toBeGreaterThan(0);
      for (const a of h!.actions) expect(isKnownAction(a), `${k}: ${a}`).toBe(true);
    }
    expect(settingsHistoryFilter('nonsense')).toBeNull();
  });

  it('reads the stored sections by their own target and the finance settings by the finance target', () => {
    expect(settingsHistoryFilter('alert-rules')).toEqual({ actions: ['settings.alert_rules.changed'], target: { type: 'settings', id: 'alert-rules' } });
    expect(settingsHistoryFilter('approval-limits')).toEqual({ actions: ['finance.settings.changed'], target: { type: 'settings', id: 'finance' } });
    expect(settingsHistoryFilter('finance-year')).toEqual(settingsHistoryFilter('approval-limits'));
    expect(settingsHistoryFilter('task-sizes')).toEqual({ actions: ['task.size_rules.changed'] });
  });

  it("never lists one person's leave allowance (and its reason) in a history that settings.view alone opens", () => {
    expect(settingsHistoryFilter('leave-types')).toEqual({ actions: ['settings.leave_type.created', 'settings.leave_type.updated', 'settings.leave_type.archived'] });
    for (const k of SETTINGS_SECTION_KEYS) expect(settingsHistoryFilter(k)?.actions ?? [], k).not.toContain('settings.leave_entitlement.set');
  });
});
