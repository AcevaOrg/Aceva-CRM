/**
 * The widgets of the Home dashboard of each role (Module 12 part D; spec 9.12; design 4.4 and 5.4; RECONCILIATION A.10 and B13). Pure: no Nest,
 * no Prisma, no database.
 *
 * Six variants, one per role of the final company structure (there is no "team lead"): the Owner (`executive`), the Director, the CTO, Sales,
 * Finance and the Developer / SQA (`employee`). The layout of a variant is its ordered list of widget keys, taken from the screen
 * (`frontend/src/features/home/components/home-layouts.tsx`, which a test reads) and from the table of spec 9.12.
 *
 * NO FINANCE FIGURES ARE IN `GET /dashboard/home` (RECONCILIATION A.10). The two finance widgets, `finance_kpis` (the KPI row: cash, revenue,
 * expenses, profit, unpaid invoices) and `revenue_expense` (the graph), stay on Module 11's two finance-screen endpoints (flag `m11`, 10-minute
 * idle rule); the home endpoint leaves them out of every variant, so a polled home call never carries a finance figure on the 30-minute class.
 * `financeWidgetsFor(variant)` says which of them the screen of that variant shows from those endpoints. The payroll widget carries the stage
 * of the payroll run only (no salary), and the billing widget waits for Module 13.
 *
 * `variantFor` only looks at the ROLE key. What the person may actually receive inside the layout is decided by `dashboard-gating.ts`
 * (permission and level), so a developer who is given an extra permission still gets the developer layout.
 *
 * Signatures chosen where the design left them open: `layoutFor(variant)` returns the keys in screen order; `capItems(list, n)` returns
 * `{ items, total }`; the widget keys are the snake_case keys of the design.
 */

export const HOME_VARIANTS = ['employee', 'sales', 'finance', 'cto', 'director', 'executive'] as const;
export type HomeVariant = (typeof HOME_VARIANTS)[number];

/** Every widget the home endpoint can return (the finance widgets are NOT among them). */
export const HOME_WIDGET_KEYS = [
  'check_in', 'my_tasks', 'leave_balance', 'my_scorecard', 'announcements', 'meetings', 'my_sales_day', 'payroll_stage', 'billing',
  'team_kpis', 'team_today', 'team_workload', 'review_queue', 'approvals', 'security_alerts', 'team_overdue', 'online_now', 'backup',
  'pipeline', 'oversight',
] as const;
export type HomeWidgetKey = (typeof HOME_WIDGET_KEYS)[number];

/** The widgets served by Module 11's finance-screen endpoints, never by `/dashboard/home`. */
export const FINANCE_WIDGET_KEYS = ['finance_kpis', 'revenue_expense'] as const;
export type FinanceWidgetKey = (typeof FINANCE_WIDGET_KEYS)[number];

/** The ordered widgets of each variant on `GET /dashboard/home`. */
export const HOME_LAYOUTS: Readonly<Record<HomeVariant, readonly HomeWidgetKey[]>> = {
  /** Developer / SQA (L5). */
  employee: ['check_in', 'my_tasks', 'leave_balance', 'my_scorecard', 'announcements', 'meetings'],
  /** Sales (L4). */
  sales: ['check_in', 'my_sales_day', 'my_tasks', 'announcements', 'leave_balance', 'my_scorecard'],
  /** Finance (L4): prepares; the Director approves. The KPI row and the revenue graph come from Module 11. */
  finance: ['check_in', 'my_tasks', 'payroll_stage', 'billing', 'leave_balance', 'announcements'],
  /** CTO (L3): runs development. */
  cto: ['check_in', 'team_kpis', 'team_today', 'team_workload', 'review_queue', 'approvals', 'security_alerts', 'team_overdue', 'online_now', 'backup'],
  /** Director (L2): the approver; the sales team's day is `my_sales_day`. */
  director: ['check_in', 'team_kpis', 'approvals', 'payroll_stage', 'pipeline', 'billing', 'team_today', 'my_sales_day'],
  /** Owner (L1): sees everything, approves nothing; `oversight` lists what waits for the Director. */
  executive: ['team_kpis', 'oversight', 'payroll_stage', 'pipeline', 'security_alerts', 'online_now', 'billing', 'backup'],
};

/** The finance widgets that a variant's screen shows from Module 11's endpoints (in screen order). */
export const FINANCE_WIDGETS_BY_VARIANT: Readonly<Record<HomeVariant, readonly FinanceWidgetKey[]>> = {
  employee: [],
  sales: [],
  finance: ['finance_kpis', 'revenue_expense'],
  cto: [],
  director: ['finance_kpis', 'revenue_expense'],
  executive: ['finance_kpis', 'revenue_expense'],
};

const ROLE_VARIANT: Readonly<Record<string, HomeVariant>> = {
  owner: 'executive',
  director: 'director',
  cto: 'cto',
  sales: 'sales',
  finance: 'finance',
  employee: 'employee',
};

/** The variant of a role key. Anything else, including nothing, is the developer's: the least a person can get. */
export function variantFor(roleKey: string | null | undefined): HomeVariant {
  if (typeof roleKey !== 'string') return 'employee';
  return Object.prototype.hasOwnProperty.call(ROLE_VARIANT, roleKey) ? ROLE_VARIANT[roleKey] : 'employee';
}

/** The ordered widget keys of a variant (a copy). */
export function layoutFor(variant: HomeVariant): HomeWidgetKey[] {
  return [...HOME_LAYOUTS[variant]];
}

/** The finance widgets the screen of this variant shows from Module 11 (a copy). */
export function financeWidgetsFor(variant: HomeVariant): FinanceWidgetKey[] {
  return [...FINANCE_WIDGETS_BY_VARIANT[variant]];
}

/** How a "team KPIs" widget counts people: the CTO's own team, the Director's reporting line, the Owner's whole company. */
export type TeamKpiScope = 'team' | 'reporting_line' | 'company';

export function teamKpiScopeFor(variant: HomeVariant): TeamKpiScope | null {
  switch (variant) {
    case 'cto':
      return 'team';
    case 'director':
      return 'reporting_line';
    case 'executive':
      return 'company';
    default:
      return null;
  }
}

/** How many items a list widget returns (the rest is in `total`). */
export const WIDGET_ITEM_LIMITS: Readonly<Partial<Record<HomeWidgetKey, number>>> = {
  my_tasks: 5,
  team_overdue: 5,
  review_queue: 5,
  approvals: 5,
  oversight: 10,
  security_alerts: 5,
  online_now: 8,
};

/** The first `n` items and the full count. */
export function capItems<T>(list: readonly T[], n: number): { items: T[]; total: number } {
  const limit = Number.isNaN(n) ? 0 : Math.max(0, Math.floor(n));
  return { items: list.slice(0, limit), total: list.length };
}
