/**
 * Which home widgets a viewer may receive, by permission and level, and which of those are only placeholders (Module 12 part D; design 4.4
 * `allowedWidgets` and 5.4). Pure: no Nest, no Prisma, no database.
 *
 * Two layers, so one mistake cannot leak data:
 *   1. the LAYOUT of the viewer's role (`dashboard-layouts.ts`) says which widgets that role's home has;
 *   2. the GATE of each widget (this file) says which permissions and which levels may receive it. A person who lacks the gate simply does not
 *      get the widget: it is OMITTED, never returned as "forbidden" or as an error, so the screen cannot tell that it exists.
 * Both must pass. A developer who is handed `activity.view_all` by mistake still gets the developer layout; a Sales person whose layout is
 * edited by mistake to include the payroll stage still does not pass the payroll gate.
 *
 * Levels: 1 = Owner, 2 = Director, 3 = CTO, 4 = Sales and Finance, 5 = Developer / SQA. Team, company and security widgets are for levels 1 to 3
 * only (`maxLevel: 3`), the approvals widget for levels 2 and 3 (the Owner has `oversight`, the read-only list of everything waiting for the
 * Director, instead), `oversight` for level 1 only, the sales pipeline for levels 1 and 2.
 *
 * What a widget carries (the data class), so a reviewer can see at a glance who may get what:
 *   own       the viewer's own data only (check-in, own tasks, own leave balance, own scorecard, own sales day)
 *   team      people below the viewer, scoped by the module service the viewer is passed to as the actor
 *   company   company-wide: every approval waiting for the Director, who is online, the sales pipeline
 *   finance   the stage of the payroll run (no salary or amount), billing
 *   security  open security alerts and the audit-chain status, backups
 *   content   announcements and meetings
 * No widget carries a salary, a payslip, a journal amount or another person's score to a person without the matching permission; the finance
 * KPI row and the revenue graph are not home widgets at all (RECONCILIATION A.10).
 *
 * PLACEHOLDERS: a widget whose module is not built (billing, announcements, meetings, my sales day, pipeline) is returned as `unavailable`
 * with the module's name ("Available when Module 14 is switched on"), never as an error. A later module registers its provider; the service then
 * passes its key in `available`.
 *
 * Signatures chosen where the design left them open: `widgetAllowed(key, viewer)`; `allowedWidgets(viewer)` lists every key the viewer may get;
 * `planHome(viewer, { available })` returns the widgets to build or to show as placeholders, in layout order.
 */
import { HOME_LAYOUTS, HOME_WIDGET_KEYS, variantFor, type HomeVariant, type HomeWidgetKey } from './dashboard-layouts';

type Permissions = ReadonlySet<string> | readonly string[];

/** Who is looking: the role key, the level number (1 to 5) and the effective permissions (role and duties). */
export interface HomeViewer {
  roleKey: string;
  level: number;
  permissions: Permissions;
}

/** A widget is given when the viewer holds ANY ONE of the permissions in `any` and the level is within `minLevel` to `maxLevel` (when given). */
export interface WidgetGate {
  any: readonly string[];
  minLevel?: number;
  maxLevel?: number;
}

export const WIDGET_GATES: Readonly<Record<HomeWidgetKey, WidgetGate>> = {
  check_in: { any: ['attendance.self'] },
  my_tasks: { any: ['task.view_own'] },
  leave_balance: { any: ['leave.request'] },
  my_scorecard: { any: ['performance.view_own'] },
  team_kpis: { any: ['activity.view_team', 'task.view_team'], maxLevel: 3 },
  team_today: { any: ['attendance.view_team'], maxLevel: 3 },
  team_workload: { any: ['task.view_team'], maxLevel: 3 },
  team_overdue: { any: ['task.view_team'], maxLevel: 3 },
  review_queue: { any: ['task.review'], maxLevel: 3 },
  approvals: { any: ['approval.approve'], minLevel: 2, maxLevel: 3 },
  oversight: { any: ['activity.view_all'], maxLevel: 1 },
  security_alerts: { any: ['activity.security'], maxLevel: 3 },
  online_now: { any: ['activity.view_all'], maxLevel: 3 },
  payroll_stage: { any: ['payroll.view'] },
  backup: { any: ['backup.view'], maxLevel: 3 },
  billing: { any: ['billing.view'] },
  announcements: { any: ['comms.use'] },
  meetings: { any: ['comms.use'] },
  my_sales_day: { any: ['sales.own'] },
  pipeline: { any: ['sales.all'], maxLevel: 2 },
};

export type WidgetDataClass = 'own' | 'team' | 'company' | 'finance' | 'security' | 'content';

export const WIDGET_DATA_CLASS: Readonly<Record<HomeWidgetKey, WidgetDataClass>> = {
  check_in: 'own',
  my_tasks: 'own',
  leave_balance: 'own',
  my_scorecard: 'own',
  my_sales_day: 'own',
  team_kpis: 'team',
  team_today: 'team',
  team_workload: 'team',
  team_overdue: 'team',
  review_queue: 'team',
  approvals: 'team',
  oversight: 'company',
  online_now: 'company',
  pipeline: 'company',
  payroll_stage: 'finance',
  billing: 'finance',
  security_alerts: 'security',
  backup: 'security',
  announcements: 'content',
  meetings: 'content',
};

/** The module that supplies each widget, as the placeholder names it. */
export const WIDGET_MODULE: Readonly<Record<HomeWidgetKey, string>> = {
  check_in: 'Module 7',
  my_tasks: 'Module 5',
  leave_balance: 'Module 7',
  my_scorecard: 'Module 6',
  team_kpis: 'Module 5',
  team_today: 'Module 7',
  team_workload: 'Module 5',
  team_overdue: 'Module 5',
  review_queue: 'Module 5',
  approvals: 'Module 5',
  oversight: 'Module 5',
  security_alerts: 'Module 4',
  online_now: 'Module 4',
  payroll_stage: 'Module 8',
  backup: 'Module 12',
  billing: 'Module 13',
  announcements: 'Module 14',
  meetings: 'Module 14',
  my_sales_day: 'Module 15',
  pipeline: 'Module 15',
};

/** The widgets whose module is not built: they are placeholders until that module registers its own provider. */
export const PLACEHOLDER_WIDGETS: readonly HomeWidgetKey[] = ['billing', 'announcements', 'meetings', 'my_sales_day', 'pipeline'];

/** The keys that have a real provider today (every widget except the placeholders). */
export const BUILT_WIDGET_KEYS: ReadonlySet<HomeWidgetKey> = new Set(HOME_WIDGET_KEYS.filter((k) => !PLACEHOLDER_WIDGETS.includes(k)));

const has = (perms: Permissions, key: string): boolean => (Array.isArray(perms) ? (perms as readonly string[]).includes(key) : (perms as ReadonlySet<string>).has(key));

/** "Available when Module 14 is switched on". */
export function unavailableMessage(key: HomeWidgetKey): string {
  return `Available when ${WIDGET_MODULE[key]} is switched on`;
}

/** May this viewer receive this widget (permission and level)? An unknown key is never allowed. */
export function widgetAllowed(key: string, viewer: HomeViewer): boolean {
  if (!Object.prototype.hasOwnProperty.call(WIDGET_GATES, key)) return false;
  const gate = WIDGET_GATES[key as HomeWidgetKey];
  if (!Number.isInteger(viewer.level)) return false;
  if (gate.minLevel !== undefined && viewer.level < gate.minLevel) return false;
  if (gate.maxLevel !== undefined && viewer.level > gate.maxLevel) return false;
  return gate.any.some((p) => has(viewer.permissions, p));
}

/** Every widget key the viewer may receive, whatever the layout (in the order of `HOME_WIDGET_KEYS`). */
export function allowedWidgets(viewer: HomeViewer): HomeWidgetKey[] {
  return HOME_WIDGET_KEYS.filter((k) => widgetAllowed(k, viewer));
}

export interface HomeWidgetPlan {
  key: HomeWidgetKey;
  /** `build`: ask the provider; `unavailable`: answer a placeholder with the module's name. */
  mode: 'build' | 'unavailable';
  /** For `unavailable`. */
  module?: string;
  message?: string;
}

export interface HomePlan {
  variant: HomeVariant;
  widgets: HomeWidgetPlan[];
}

/**
 * The widgets of the viewer's home, in layout order: the layout of the role, minus what the gates refuse, with the widgets that have no
 * provider (`available`, default `BUILT_WIDGET_KEYS`) as placeholders. Nothing here fails: a refused widget is left out, a missing module
 * is `unavailable`.
 */
export function planHome(viewer: HomeViewer, options: { available?: ReadonlySet<string> } = {}): HomePlan {
  const available = options.available ?? BUILT_WIDGET_KEYS;
  const variant = variantFor(viewer.roleKey);
  const widgets: HomeWidgetPlan[] = [];
  for (const key of HOME_LAYOUTS[variant]) {
    if (!widgetAllowed(key, viewer)) continue;
    if (available.has(key)) widgets.push({ key, mode: 'build' });
    else widgets.push({ key, mode: 'unavailable', module: WIDGET_MODULE[key], message: unavailableMessage(key) });
  }
  return { variant, widgets };
}
