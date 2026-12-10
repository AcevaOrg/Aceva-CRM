import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROLE_SEEDS } from '../../../prisma/permission-catalogue';
import {
  FINANCE_WIDGETS_BY_VARIANT,
  FINANCE_WIDGET_KEYS,
  HOME_LAYOUTS,
  HOME_VARIANTS,
  HOME_WIDGET_KEYS,
  WIDGET_ITEM_LIMITS,
  capItems,
  financeWidgetsFor,
  layoutFor,
  teamKpiScopeFor,
  variantFor,
  type HomeVariant,
} from './dashboard-layouts';

const frontendFile = (relative: string): string => readFileSync(resolve(process.cwd(), '../frontend/src/features/home/components', relative), 'utf8');

/** The component each widget of the screen is drawn by. */
const COMPONENT_KEY: Record<string, string> = {
  CheckInCard: 'check_in',
  MyTasksWidget: 'my_tasks',
  LeaveBalanceWidget: 'leave_balance',
  PerformanceWidget: 'my_scorecard',
  AnnouncementsWidget: 'announcements',
  MeetingsWidget: 'meetings',
  MySalesDayWidget: 'my_sales_day',
  FinanceKpiRow: 'finance_kpis',
  PayrollStageWidget: 'payroll_stage',
  BillingWidget: 'billing',
  RevenueExpenseWidget: 'revenue_expense',
  TeamKpiRow: 'team_kpis',
  TeamTodayCard: 'team_today',
  TeamWorkloadWidget: 'team_workload',
  ReviewQueueWidget: 'review_queue',
  ApprovalsWidget: 'approvals',
  SecurityAlertsWidget: 'security_alerts',
  TeamOverdueWidget: 'team_overdue',
  OnlineNowWidget: 'online_now',
  BackupWidget: 'backup',
  PipelineWidget: 'pipeline',
  OversightWidget: 'oversight',
};

/** The widgets of each variant exactly as the screen draws them, in order, finance widgets included. */
function screenLayouts(): Record<string, string[]> {
  const text = frontendFile('home-layouts.tsx');
  const body = text.slice(text.indexOf('export function HomeLayout'));
  const out: Record<string, string[]> = {};
  const blocks = body.split(/\n\s*case "/).slice(1);
  for (const block of blocks) {
    const name = block.slice(0, block.indexOf('"'));
    const keys = [...block.matchAll(/<([A-Z][A-Za-z]+)\b/g)].map((m) => m[1]).filter((c) => c !== 'Stack' && c !== 'Grid').map((c) => COMPONENT_KEY[c]);
    out[name] = keys;
  }
  return out;
}

describe('the six variants', () => {
  it('are the six roles of the final company structure', () => {
    expect([...HOME_VARIANTS].sort()).toEqual(['cto', 'director', 'employee', 'executive', 'finance', 'sales']);
    expect(Object.keys(HOME_LAYOUTS).sort()).toEqual([...HOME_VARIANTS].sort());
  });

  it('are the variants of the screen', () => {
    const text = readFileSync(resolve(process.cwd(), '../frontend/src/features/home/components/home-screen.tsx'), 'utf8');
    const union = /export type HomeVariant = ([^;]+);/.exec(text)![1];
    expect([...union.matchAll(/"(\w+)"/g)].map((m) => m[1]).sort()).toEqual([...HOME_VARIANTS].sort());
  });
});

describe('the exact widget list of each role', () => {
  it('Developer / SQA', () => {
    expect(layoutFor('employee')).toEqual(['check_in', 'my_tasks', 'leave_balance', 'my_scorecard', 'announcements', 'meetings']);
  });

  it('Sales', () => {
    expect(layoutFor('sales')).toEqual(['check_in', 'my_sales_day', 'my_tasks', 'announcements', 'leave_balance', 'my_scorecard']);
  });

  it('Finance (the KPI row and the revenue graph are not here)', () => {
    expect(layoutFor('finance')).toEqual(['check_in', 'my_tasks', 'payroll_stage', 'billing', 'leave_balance', 'announcements']);
  });

  it('CTO', () => {
    expect(layoutFor('cto')).toEqual(['check_in', 'team_kpis', 'team_today', 'team_workload', 'review_queue', 'approvals', 'security_alerts', 'team_overdue', 'online_now', 'backup']);
  });

  it('Director (the sales team\'s day is my_sales_day)', () => {
    expect(layoutFor('director')).toEqual(['check_in', 'team_kpis', 'approvals', 'payroll_stage', 'pipeline', 'billing', 'team_today', 'my_sales_day']);
  });

  it('Owner (waiting for the Director is oversight)', () => {
    expect(layoutFor('executive')).toEqual(['team_kpis', 'oversight', 'payroll_stage', 'pipeline', 'security_alerts', 'online_now', 'billing', 'backup']);
  });

  it('has no widget twice in a layout', () => {
    for (const v of HOME_VARIANTS) expect(new Set(HOME_LAYOUTS[v]).size, v).toBe(HOME_LAYOUTS[v].length);
  });

  it('uses only known widget keys, and every key is used by at least one variant', () => {
    const used = new Set<string>();
    for (const v of HOME_VARIANTS) for (const k of HOME_LAYOUTS[v]) {
      expect(HOME_WIDGET_KEYS, `${v}: ${k}`).toContain(k);
      used.add(k);
    }
    expect([...used].sort()).toEqual([...HOME_WIDGET_KEYS].sort());
  });

  it('gives a developer no finance, team, security or approval widget', () => {
    const forbidden = ['payroll_stage', 'billing', 'pipeline', 'team_kpis', 'team_today', 'team_workload', 'team_overdue', 'review_queue', 'approvals', 'oversight', 'security_alerts', 'online_now', 'backup'];
    for (const k of layoutFor('employee')) expect(forbidden).not.toContain(k);
    for (const k of layoutFor('sales')) expect(forbidden).not.toContain(k);
  });

  it('gives the CTO no finance, payroll, billing or sales widget', () => {
    for (const k of layoutFor('cto')) expect(['payroll_stage', 'billing', 'pipeline', 'my_sales_day', 'oversight']).not.toContain(k);
  });

  it('gives the Owner "oversight" and no approvals, the Director and the CTO "approvals" and no oversight', () => {
    expect(layoutFor('executive')).toContain('oversight');
    expect(layoutFor('executive')).not.toContain('approvals');
    expect(layoutFor('director')).toContain('approvals');
    expect(layoutFor('director')).not.toContain('oversight');
    expect(layoutFor('cto')).toContain('approvals');
    expect(layoutFor('cto')).not.toContain('oversight');
  });

  it('gives the Owner no check-in and no personal widgets (the Owner views, and the executive layout shows no action buttons)', () => {
    for (const k of ['check_in', 'my_tasks', 'leave_balance', 'my_scorecard', 'my_sales_day']) expect(layoutFor('executive')).not.toContain(k);
  });

  it('returns a copy, so a caller cannot change the layout', () => {
    const a = layoutFor('cto');
    a.push('billing');
    a.length = 0;
    expect(layoutFor('cto')).toHaveLength(10);
    const f = financeWidgetsFor('director');
    f.length = 0;
    expect(financeWidgetsFor('director')).toHaveLength(2);
  });
});

describe('no finance widget in the home endpoint (RECONCILIATION A.10)', () => {
  it('has neither the KPI row nor the revenue graph in any layout', () => {
    for (const v of HOME_VARIANTS) for (const k of FINANCE_WIDGET_KEYS) expect(HOME_LAYOUTS[v] as readonly string[], `${v}: ${k}`).not.toContain(k);
    for (const k of FINANCE_WIDGET_KEYS) expect(HOME_WIDGET_KEYS as readonly string[]).not.toContain(k);
  });

  it('says which finance widgets the screen of a variant shows from the Module 11 endpoints', () => {
    expect(financeWidgetsFor('finance')).toEqual(['finance_kpis', 'revenue_expense']);
    expect(financeWidgetsFor('director')).toEqual(['finance_kpis', 'revenue_expense']);
    expect(financeWidgetsFor('executive')).toEqual(['finance_kpis', 'revenue_expense']);
    for (const v of ['employee', 'sales', 'cto'] as HomeVariant[]) expect(financeWidgetsFor(v), v).toEqual([]);
    expect(Object.keys(FINANCE_WIDGETS_BY_VARIANT).sort()).toEqual([...HOME_VARIANTS].sort());
  });
});

describe('the screen and the endpoint agree', () => {
  const screen = screenLayouts();

  it('draws the same widgets in the same order, once the two finance widgets are taken out', () => {
    expect(Object.keys(screen).sort()).toEqual([...HOME_VARIANTS].sort());
    for (const v of HOME_VARIANTS) {
      expect(screen[v].filter((k) => !(FINANCE_WIDGET_KEYS as readonly string[]).includes(k)), v).toEqual(layoutFor(v));
    }
  });

  it('draws the finance widgets of each variant in the order of financeWidgetsFor', () => {
    for (const v of HOME_VARIANTS) {
      expect(screen[v].filter((k) => (FINANCE_WIDGET_KEYS as readonly string[]).includes(k)), v).toEqual(financeWidgetsFor(v));
    }
  });

  it('knows every component the screen draws', () => {
    for (const v of Object.keys(screen)) expect(screen[v].every((k) => typeof k === 'string'), v).toBe(true);
  });
});

describe('variantFor', () => {
  it('maps the six role keys', () => {
    expect(variantFor('owner')).toBe('executive');
    expect(variantFor('director')).toBe('director');
    expect(variantFor('cto')).toBe('cto');
    expect(variantFor('sales')).toBe('sales');
    expect(variantFor('finance')).toBe('finance');
    expect(variantFor('employee')).toBe('employee');
  });

  it('gives the developer layout to anything unknown, never more', () => {
    for (const bad of ['', 'admin', 'Owner', 'OWNER', 'ceo', 'team_lead', 'toString', '__proto__', 'constructor', null, undefined]) expect(variantFor(bad), String(bad)).toBe('employee');
  });

  it('covers every role of the permission catalogue', () => {
    for (const role of ROLE_SEEDS) expect(HOME_VARIANTS).toContain(variantFor(role.key));
    expect(ROLE_SEEDS.map((r) => variantFor(r.key)).sort()).toEqual([...HOME_VARIANTS].sort());
  });

  it('is the mapping of the screen', () => {
    const text = readFileSync(resolve(process.cwd(), '../frontend/src/features/home/components/home-screen.tsx'), 'utf8');
    const cases = [...text.matchAll(/case "(\w+)":\s*return "(\w+)";/g)].map((m) => [m[1], m[2]]);
    expect(cases.length).toBe(5);
    for (const [role, variant] of cases) expect(variantFor(role), role).toBe(variant);
    expect(variantFor('developer')).toBe('employee');
  });
});

describe('team KPI scope', () => {
  it('is the team for the CTO, the reporting line for the Director, the company for the Owner and none for the rest', () => {
    expect(teamKpiScopeFor('cto')).toBe('team');
    expect(teamKpiScopeFor('director')).toBe('reporting_line');
    expect(teamKpiScopeFor('executive')).toBe('company');
    for (const v of ['employee', 'sales', 'finance'] as HomeVariant[]) expect(teamKpiScopeFor(v), v).toBeNull();
  });

  it('is given to exactly the variants that have the team KPI widget', () => {
    for (const v of HOME_VARIANTS) expect(teamKpiScopeFor(v) !== null, v).toBe(HOME_LAYOUTS[v].includes('team_kpis'));
  });
});

describe('capItems and the limits', () => {
  it('keeps the first n and the total', () => {
    expect(capItems([1, 2, 3, 4, 5, 6, 7], 5)).toEqual({ items: [1, 2, 3, 4, 5], total: 7 });
    expect(capItems([1, 2], 5)).toEqual({ items: [1, 2], total: 2 });
    expect(capItems([], 5)).toEqual({ items: [], total: 0 });
  });

  it('handles an odd n without throwing', () => {
    expect(capItems([1, 2, 3], 0)).toEqual({ items: [], total: 3 });
    expect(capItems([1, 2, 3], -2)).toEqual({ items: [], total: 3 });
    expect(capItems([1, 2, 3], 1.9)).toEqual({ items: [1], total: 3 });
    expect(capItems([1, 2, 3], Number.NaN)).toEqual({ items: [], total: 3 });
    expect(capItems([1, 2, 3], Number.POSITIVE_INFINITY)).toEqual({ items: [1, 2, 3], total: 3 });
  });

  it('does not change the list it is given', () => {
    const list = [1, 2, 3];
    capItems(list, 1).items.push(9);
    expect(list).toEqual([1, 2, 3]);
  });

  it('has the limits of the design (5 tasks, 5 approvals, 10 oversight rows, 8 online)', () => {
    expect(WIDGET_ITEM_LIMITS).toEqual({ my_tasks: 5, team_overdue: 5, review_queue: 5, approvals: 5, oversight: 10, security_alerts: 5, online_now: 8 });
    for (const k of Object.keys(WIDGET_ITEM_LIMITS)) expect(HOME_WIDGET_KEYS as readonly string[]).toContain(k);
  });
});
