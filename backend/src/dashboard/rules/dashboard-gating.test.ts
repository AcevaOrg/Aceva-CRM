import { describe, expect, it } from 'vitest';
import { DUTY_SEEDS, PERMISSION_KEYS, ROLE_SEEDS } from '../../../prisma/permission-catalogue';
import { HOME_LAYOUTS, HOME_VARIANTS, HOME_WIDGET_KEYS, type HomeWidgetKey } from './dashboard-layouts';
import {
  BUILT_WIDGET_KEYS,
  PLACEHOLDER_WIDGETS,
  WIDGET_DATA_CLASS,
  WIDGET_GATES,
  WIDGET_MODULE,
  allowedWidgets,
  planHome,
  unavailableMessage,
  widgetAllowed,
  type HomeViewer,
} from './dashboard-gating';

/** A person as the real catalogue builds them: the permissions of the role plus the permissions of the duties. */
function person(role: string, level: number, duties: string[] = []): HomeViewer {
  const permissions = new Set([...ROLE_SEEDS.find((r) => r.key === role)!.permissions, ...duties.flatMap((d) => DUTY_SEEDS.find((x) => x.key === d)!.permissions)]);
  return { roleKey: role, level, permissions };
}

const owner = person('owner', 1);
const director = person('director', 2, ['hr', 'sales_manager']);
const cto = person('cto', 3);
const sales = person('sales', 4);
const finance = person('finance', 4, ['finance']);
const developer = person('employee', 5);

const OWN: HomeWidgetKey[] = ['check_in', 'my_tasks', 'leave_balance', 'my_scorecard'];
const TEAM: HomeWidgetKey[] = ['team_kpis', 'team_today', 'team_workload', 'team_overdue', 'review_queue'];

describe('the gate of every widget', () => {
  it('has a gate, a data class and a module for every widget, and no other', () => {
    expect(Object.keys(WIDGET_GATES).sort()).toEqual([...HOME_WIDGET_KEYS].sort());
    expect(Object.keys(WIDGET_DATA_CLASS).sort()).toEqual([...HOME_WIDGET_KEYS].sort());
    expect(Object.keys(WIDGET_MODULE).sort()).toEqual([...HOME_WIDGET_KEYS].sort());
  });

  it('only names permissions that exist, and sensible levels', () => {
    for (const [key, gate] of Object.entries(WIDGET_GATES)) {
      expect(gate.any.length, key).toBeGreaterThan(0);
      for (const p of gate.any) expect(PERMISSION_KEYS, `${key}: ${p}`).toContain(p);
      if (gate.minLevel !== undefined) expect(gate.minLevel >= 1 && gate.minLevel <= 5, key).toBe(true);
      if (gate.maxLevel !== undefined) expect(gate.maxLevel >= 1 && gate.maxLevel <= 5, key).toBe(true);
      if (gate.minLevel !== undefined && gate.maxLevel !== undefined) expect(gate.minLevel, key).toBeLessThanOrEqual(gate.maxLevel);
    }
  });

  it('keeps team, company and security widgets to levels 1 to 3, and the Owner\'s list to level 1', () => {
    for (const key of HOME_WIDGET_KEYS) {
      if (['team', 'company', 'security'].includes(WIDGET_DATA_CLASS[key])) expect(WIDGET_GATES[key].maxLevel, key).toBeLessThanOrEqual(3);
    }
    expect(WIDGET_GATES.oversight.maxLevel).toBe(1);
    expect(WIDGET_GATES.approvals.minLevel).toBe(2);
    expect(WIDGET_GATES.pipeline.maxLevel).toBe(2);
  });

  it('asks for the finance permission on every finance-class widget', () => {
    const finance = HOME_WIDGET_KEYS.filter((k) => WIDGET_DATA_CLASS[k] === 'finance');
    expect(finance.sort()).toEqual(['billing', 'payroll_stage']);
    expect(WIDGET_GATES.payroll_stage.any).toEqual(['payroll.view']);
    expect(WIDGET_GATES.billing.any).toEqual(['billing.view']);
  });

  it('names the module of a placeholder and phrases it as the screen does', () => {
    expect(unavailableMessage('announcements')).toBe('Available when Module 14 is switched on');
    expect(unavailableMessage('billing')).toBe('Available when Module 13 is switched on');
    expect(unavailableMessage('pipeline')).toBe('Available when Module 15 is switched on');
    expect([...PLACEHOLDER_WIDGETS].sort()).toEqual(['announcements', 'billing', 'meetings', 'my_sales_day', 'pipeline']);
    expect(HOME_WIDGET_KEYS.filter((k) => !BUILT_WIDGET_KEYS.has(k)).sort()).toEqual([...PLACEHOLDER_WIDGETS].sort());
  });
});

describe('who may receive which widget (real permissions of the catalogue)', () => {
  it('a developer: own widgets and content, nothing else', () => {
    expect(allowedWidgets(developer)).toEqual(['check_in', 'my_tasks', 'leave_balance', 'my_scorecard', 'announcements', 'meetings']);
  });

  it('Sales: the same plus the own sales day', () => {
    expect(allowedWidgets(sales).sort()).toEqual([...OWN, 'announcements', 'meetings', 'my_sales_day'].sort());
  });

  it('Finance: own widgets, the payroll stage and billing; no team, security or sales widget', () => {
    expect(allowedWidgets(finance).sort()).toEqual([...OWN, 'announcements', 'meetings', 'payroll_stage', 'billing'].sort());
  });

  it('the CTO: team, security, backup and approvals; no payroll, billing, sales or oversight', () => {
    expect(allowedWidgets(cto).sort()).toEqual([...OWN, ...TEAM, 'announcements', 'meetings', 'approvals', 'security_alerts', 'online_now', 'backup'].sort());
    for (const k of ['payroll_stage', 'billing', 'pipeline', 'my_sales_day', 'oversight'] as const) expect(widgetAllowed(k, cto), k).toBe(false);
  });

  it('the Director: everything but the Owner\'s oversight list', () => {
    expect(allowedWidgets(director).sort()).toEqual(HOME_WIDGET_KEYS.filter((k) => k !== 'oversight').sort());
  });

  it('the Owner: everything but the approvals widget (oversight instead) and the review queue (the Owner reviews no task)', () => {
    expect(allowedWidgets(owner).sort()).toEqual(HOME_WIDGET_KEYS.filter((k) => k !== 'approvals' && k !== 'review_queue').sort());
    expect(widgetAllowed('review_queue', owner)).toBe(false);
    expect(widgetAllowed('oversight', owner)).toBe(true);
    expect(widgetAllowed('approvals', owner)).toBe(false);
  });

  it('a widget is refused when the permission is missing, even at the right level', () => {
    const noPay: HomeViewer = { ...finance, permissions: new Set([...finance.permissions].filter((p) => p !== 'payroll.view')) };
    expect(widgetAllowed('payroll_stage', finance)).toBe(true);
    expect(widgetAllowed('payroll_stage', noPay)).toBe(false);
    expect(widgetAllowed('billing', noPay)).toBe(true);
  });

  it('a widget is refused when the level is wrong, even with the permission (a developer who is given activity.view_all)', () => {
    const mistaken: HomeViewer = { ...developer, permissions: new Set([...developer.permissions, 'activity.view_all', 'activity.security', 'task.view_team', 'backup.view', 'approval.approve', 'sales.all']) };
    for (const k of ['online_now', 'security_alerts', 'team_workload', 'team_overdue', 'team_kpis', 'backup', 'approvals', 'pipeline', 'oversight'] as const) {
      expect(widgetAllowed(k, mistaken), k).toBe(false);
    }
  });

  it('level boundaries: approvals for levels 2 and 3 only, oversight for level 1 only, pipeline for levels 1 and 2', () => {
    const all = new Set(PERMISSION_KEYS);
    const at = (level: number): HomeViewer => ({ roleKey: 'x', level, permissions: all });
    expect([1, 2, 3, 4, 5].filter((l) => widgetAllowed('approvals', at(l)))).toEqual([2, 3]);
    expect([1, 2, 3, 4, 5].filter((l) => widgetAllowed('oversight', at(l)))).toEqual([1]);
    expect([1, 2, 3, 4, 5].filter((l) => widgetAllowed('pipeline', at(l)))).toEqual([1, 2]);
    expect([1, 2, 3, 4, 5].filter((l) => widgetAllowed('team_workload', at(l)))).toEqual([1, 2, 3]);
    expect([1, 2, 3, 4, 5].filter((l) => widgetAllowed('check_in', at(l)))).toEqual([1, 2, 3, 4, 5]);
  });

  it('refuses an unknown key, a level that is not a whole number and a viewer with no permissions', () => {
    expect(widgetAllowed('finance_kpis', owner)).toBe(false);
    expect(widgetAllowed('revenue_expense', owner)).toBe(false);
    expect(widgetAllowed('nonsense', owner)).toBe(false);
    expect(widgetAllowed('__proto__', owner)).toBe(false);
    expect(widgetAllowed('toString', owner)).toBe(false);
    expect(widgetAllowed('check_in', { ...owner, level: Number.NaN })).toBe(false);
    expect(widgetAllowed('check_in', { ...owner, level: 1.5 })).toBe(false);
    expect(allowedWidgets({ roleKey: 'employee', level: 5, permissions: [] })).toEqual([]);
  });

  it('works with a plain array of permissions as well as a set', () => {
    expect(widgetAllowed('check_in', { roleKey: 'employee', level: 5, permissions: ['attendance.self'] })).toBe(true);
    expect(widgetAllowed('check_in', { roleKey: 'employee', level: 5, permissions: ['task.view_own'] })).toBe(false);
  });

  it('never gives a widget of a class that carries other people\'s or company data to a person below level 3', () => {
    for (const viewer of [sales, finance, developer]) {
      for (const k of allowedWidgets(viewer)) expect(['own', 'content', 'finance'], `${viewer.roleKey}: ${k}`).toContain(WIDGET_DATA_CLASS[k]);
    }
  });

  it('gives the payroll stage and billing only to people who hold the finance permissions', () => {
    for (const viewer of [owner, director, cto, sales, finance, developer]) {
      const finWidgets = allowedWidgets(viewer).filter((k) => WIDGET_DATA_CLASS[k] === 'finance');
      const hasPayroll = (viewer.permissions as Set<string>).has('payroll.view');
      const hasBilling = (viewer.permissions as Set<string>).has('billing.view');
      expect(finWidgets.includes('payroll_stage'), viewer.roleKey).toBe(hasPayroll);
      expect(finWidgets.includes('billing'), viewer.roleKey).toBe(hasBilling);
    }
  });
});

describe('planHome: the widgets of each role, gated, in layout order', () => {
  const keys = (v: HomeViewer) => planHome(v).widgets.map((w) => w.key);
  const modes = (v: HomeViewer) => Object.fromEntries(planHome(v).widgets.map((w) => [w.key, w.mode]));

  it('Developer / SQA', () => {
    expect(planHome(developer).variant).toBe('employee');
    expect(keys(developer)).toEqual(['check_in', 'my_tasks', 'leave_balance', 'my_scorecard', 'announcements', 'meetings']);
    expect(modes(developer)).toEqual({ check_in: 'build', my_tasks: 'build', leave_balance: 'build', my_scorecard: 'build', announcements: 'unavailable', meetings: 'unavailable' });
  });

  it('Sales', () => {
    expect(planHome(sales).variant).toBe('sales');
    expect(keys(sales)).toEqual(['check_in', 'my_sales_day', 'my_tasks', 'announcements', 'leave_balance', 'my_scorecard']);
    expect(modes(sales).my_sales_day).toBe('unavailable');
  });

  it('Finance', () => {
    expect(planHome(finance).variant).toBe('finance');
    expect(keys(finance)).toEqual(['check_in', 'my_tasks', 'payroll_stage', 'billing', 'leave_balance', 'announcements']);
    expect(modes(finance)).toMatchObject({ payroll_stage: 'build', billing: 'unavailable' });
  });

  it('CTO', () => {
    expect(planHome(cto).variant).toBe('cto');
    expect(keys(cto)).toEqual(['check_in', 'team_kpis', 'team_today', 'team_workload', 'review_queue', 'approvals', 'security_alerts', 'team_overdue', 'online_now', 'backup']);
    expect(Object.values(modes(cto)).every((m) => m === 'build')).toBe(true);
  });

  it('Director', () => {
    expect(planHome(director).variant).toBe('director');
    expect(keys(director)).toEqual(['check_in', 'team_kpis', 'approvals', 'payroll_stage', 'pipeline', 'billing', 'team_today', 'my_sales_day']);
    expect(modes(director)).toMatchObject({ approvals: 'build', payroll_stage: 'build', pipeline: 'unavailable', billing: 'unavailable', my_sales_day: 'unavailable', team_today: 'build' });
  });

  it('Owner', () => {
    expect(planHome(owner).variant).toBe('executive');
    expect(keys(owner)).toEqual(['team_kpis', 'oversight', 'payroll_stage', 'pipeline', 'security_alerts', 'online_now', 'billing', 'backup']);
  });

  it('every person gets their whole layout (nobody is refused a widget of their own role)', () => {
    for (const viewer of [owner, director, cto, sales, finance, developer]) {
      expect(keys(viewer), viewer.roleKey).toEqual([...HOME_LAYOUTS[planHome(viewer).variant]]);
    }
  });

  it('turns a module that is not built into an unavailable placeholder with its name, never an error', () => {
    const billing = planHome(finance).widgets.find((w) => w.key === 'billing')!;
    expect(billing).toEqual({ key: 'billing', mode: 'unavailable', module: 'Module 13', message: 'Available when Module 13 is switched on' });
    const announcements = planHome(developer).widgets.find((w) => w.key === 'announcements')!;
    expect(announcements).toEqual({ key: 'announcements', mode: 'unavailable', module: 'Module 14', message: 'Available when Module 14 is switched on' });
    for (const w of planHome(director).widgets) expect(w.mode === 'build' || w.mode === 'unavailable').toBe(true);
  });

  it('builds a placeholder widget as soon as its module registers a provider', () => {
    const available = new Set<string>([...BUILT_WIDGET_KEYS, 'billing', 'pipeline']);
    const modeOf = (v: HomeViewer, key: string) => planHome(v, { available }).widgets.find((w) => w.key === key)!.mode;
    expect(modeOf(finance, 'billing')).toBe('build');
    expect(modeOf(director, 'pipeline')).toBe('build');
    expect(modeOf(director, 'my_sales_day')).toBe('unavailable');
  });

  it('leaves out a widget the gate refuses, never returns it as forbidden, and does not name its module', () => {
    const noBilling: HomeViewer = { ...finance, permissions: new Set([...finance.permissions].filter((p) => p !== 'billing.view')) };
    const plan = planHome(noBilling);
    expect(plan.widgets.map((w) => w.key)).toEqual(['check_in', 'my_tasks', 'payroll_stage', 'leave_balance', 'announcements']);
    expect(JSON.stringify(plan)).not.toContain('Module 13');
    expect(JSON.stringify(plan)).not.toContain('forbidden');
  });

  it('gives an unknown role the developer layout and the developer gates', () => {
    const odd: HomeViewer = { roleKey: 'ceo', level: 1, permissions: owner.permissions };
    expect(planHome(odd).variant).toBe('employee');
    expect(planHome(odd).widgets.map((w) => w.key)).toEqual(['check_in', 'my_tasks', 'leave_balance', 'my_scorecard', 'announcements', 'meetings']);
  });

  it('gives a developer who is handed extra permissions still only the developer layout', () => {
    const mistaken: HomeViewer = { ...developer, permissions: new Set([...developer.permissions, ...PERMISSION_KEYS]) };
    expect(planHome(mistaken).widgets.map((w) => w.key)).toEqual(['check_in', 'my_tasks', 'leave_balance', 'my_scorecard', 'announcements', 'meetings']);
  });

  it('never returns a finance KPI or revenue widget, for anybody', () => {
    for (const viewer of [owner, director, cto, sales, finance, developer]) {
      const plan = JSON.stringify(planHome(viewer, { available: new Set(HOME_WIDGET_KEYS) }));
      expect(plan, viewer.roleKey).not.toContain('finance_kpis');
      expect(plan, viewer.roleKey).not.toContain('revenue_expense');
    }
  });

  it('plans every layout: the six variants are reachable', () => {
    expect(HOME_VARIANTS.map((v) => planHome({ ...owner, roleKey: v === 'executive' ? 'owner' : v }).variant).sort()).toEqual([...HOME_VARIANTS].sort());
  });
});
