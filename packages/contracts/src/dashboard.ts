import { z } from 'zod';
import { approvalTypeSchema } from './approvals';
import { auditIntegrityStatusSchema } from './audit';
import { backupSummaryViewSchema } from './backup';
import { ALERT_SEVERITIES, empIdSchema } from './events';
import { notificationLinkSchema } from './notifications';
import { payrollStageSchema } from './payroll';
import { SCORECARD_BANDS, SCORECARD_STATUSES } from './performance';
import { daySchema, monthSchema } from './shared';
import { taskPrioritySchema, taskSizeSchema, taskStatusSchema } from './tasks';

/**
 * Module 12 contracts: the Home dashboard (the widgets of `GET /dashboard/home`, per role).
 *
 * Owner: the Module 12 contracts task. Other tracks read this file; they never edit it. Design: `m12-design.md` sections 4.4 and 5.4,
 * as changed by RECONCILIATION A.10 and B13: the endpoint composes only NON-finance widgets. `finance_kpis` and `revenue_expense`
 * stay on the two finance-screen endpoints of Module 11 (flag `m11`); the home endpoint omits them for every role, so they are not
 * widget keys here (`HOME_FINANCE_WIDGET_KEYS` names them, and no schema accepts them). The finance cards keep their place on the
 * Finance, Director and Owner screens, filled by those two endpoints.
 *
 * Names exported here must not clash with another contracts file: every name starts with `Home` / `home` / `HOME_` or `Dashboard` /
 * `dashboard`.
 *
 * Every item view below is a field-for-field subset of the view the owning module already returns (its task, approval, alert,
 * session, attendance or payroll view), so the screen's existing mapper reads it. No internal user id appears (people are Emp-IDs)
 * and NO AMOUNT appears anywhere: the payroll widget shows where the newest run stands (stage, month, headcount, next step), never
 * its totals. The Home page is polled and is not a finance screen (RECONCILIATION A.10 and B13), so no finance or salary figure is
 * on it, whoever asks; the strict schemas below refuse one.
 *
 * A widget is built with the viewer as the actor, so every scope rule of the owning module applies: a widget the viewer may not see is
 * left out of the list (never sent as "forbidden"); one that fails is `error` and the others stay `ok`; one whose module is not built
 * yet is `unavailable` with the module's name.
 */

// ------------------------------------------------------------------------------------------------------------------ layouts

/** One layout per role of the structure: Owner, Director, CTO, Sales, Finance, Developer (and SQA). */
export const HOME_VARIANTS = ['executive', 'director', 'cto', 'sales', 'finance', 'employee'] as const;
export const homeVariantSchema = z.enum(HOME_VARIANTS);
export type HomeVariant = z.infer<typeof homeVariantSchema>;

/** The role key of a person (`employees.role`) and the layout it gets. Any other key gets `employee`. */
export const HOME_ROLE_VARIANTS = {
  owner: 'executive',
  director: 'director',
  cto: 'cto',
  sales: 'sales',
  finance: 'finance',
  employee: 'employee',
} as const satisfies Record<string, HomeVariant>;

/** The layout of a role key; an unknown key gets the Developer layout. */
export function homeVariantForRole(roleKey: string): HomeVariant {
  return Object.prototype.hasOwnProperty.call(HOME_ROLE_VARIANTS, roleKey) ? HOME_ROLE_VARIANTS[roleKey as keyof typeof HOME_ROLE_VARIANTS] : 'employee';
}

/** The widgets `GET /dashboard/home` can return: 20 keys, none of them a finance figure. */
export const HOME_WIDGET_KEYS = [
  'check_in',
  'my_tasks',
  'leave_balance',
  'my_scorecard',
  'announcements',
  'meetings',
  'my_sales_day',
  'payroll_stage',
  'billing',
  'team_kpis',
  'team_today',
  'team_workload',
  'review_queue',
  'approvals',
  'security_alerts',
  'team_overdue',
  'online_now',
  'backup',
  'pipeline',
  'oversight',
] as const;
export const homeWidgetKeySchema = z.enum(HOME_WIDGET_KEYS);
export type HomeWidgetKey = z.infer<typeof homeWidgetKeySchema>;

/** Finance cards of the Home screens: never returned by this endpoint (Module 11 serves them on its own routes). */
export const HOME_FINANCE_WIDGET_KEYS = ['finance_kpis', 'revenue_expense'] as const;

/**
 * The widgets in order, per layout (the screen's layouts without the two finance cards). A viewer gets the keys of their layout
 * that they may see, in this order, each at most once.
 */
export const HOME_LAYOUTS = {
  employee: ['check_in', 'my_tasks', 'leave_balance', 'my_scorecard', 'announcements', 'meetings'],
  sales: ['check_in', 'my_sales_day', 'my_tasks', 'announcements', 'leave_balance', 'my_scorecard'],
  finance: ['check_in', 'my_tasks', 'payroll_stage', 'billing', 'leave_balance', 'announcements'],
  cto: ['check_in', 'team_kpis', 'team_today', 'team_workload', 'review_queue', 'approvals', 'security_alerts', 'team_overdue', 'online_now', 'backup'],
  director: ['check_in', 'team_kpis', 'approvals', 'payroll_stage', 'pipeline', 'billing', 'team_today', 'my_sales_day'],
  executive: ['team_kpis', 'oversight', 'payroll_stage', 'pipeline', 'security_alerts', 'online_now', 'billing', 'backup'],
} as const satisfies Record<HomeVariant, readonly HomeWidgetKey[]>;

/**
 * Widgets whose module is not built yet: they answer `unavailable` with the module's name until that module registers its own provider
 * under the same key. Their `ok` data is whatever that module defines (an open object here).
 */
export const HOME_PLACEHOLDER_MODULES = {
  announcements: 'Module 14',
  meetings: 'Module 14',
  billing: 'Module 13',
  my_sales_day: 'Module 15',
  pipeline: 'Module 15',
} as const satisfies Partial<Record<HomeWidgetKey, string>>;
export type HomePlaceholderKey = keyof typeof HOME_PLACEHOLDER_MODULES;

/** The longest list each list widget carries (the screen links to the full list). */
export const HOME_ITEM_LIMITS = {
  my_tasks: 5,
  team_overdue: 5,
  review_queue: 5,
  approvals: 5,
  oversight: 10,
  security_alerts: 5,
  online_now: 8,
} as const;

/** Most rows of the team tables (team today, workload). */
export const HOME_TEAM_ROWS_MAX = 500;
/** Longest message of an `unavailable` or `error` widget. */
export const HOME_MESSAGE_MAX = 300;

export const HOME_WIDGET_STATES = ['ok', 'empty', 'unavailable', 'error'] as const;
export const homeWidgetStateSchema = z.enum(HOME_WIDGET_STATES);
export type HomeWidgetState = z.infer<typeof homeWidgetStateSchema>;

/** The placeholder a provider answers for a widget whose module is not built: `unavailable`, the module and the line the screen shows. */
export function homeUnavailableWidget(key: HomePlaceholderKey): { key: HomePlaceholderKey; state: 'unavailable'; module: string; message: string } {
  const module = HOME_PLACEHOLDER_MODULES[key];
  return { key, state: 'unavailable', module, message: `Available when ${module} is switched on` };
}

// ------------------------------------------------------------------------------------------------------------ small helpers

const isoTime = z.iso.datetime();
const count = z.number().int().min(0);
const text = (max: number) => z.string().min(1).max(max);

// ------------------------------------------------------------------------------------------------------------- item views

/** A task in a list (a subset of `TaskView`, same field names). */
export const dashboardTaskItemViewSchema = z.strictObject({
  id: z.uuid(),
  number: text(40),
  title: text(300),
  assignee: empIdSchema,
  priority: taskPrioritySchema,
  size: taskSizeSchema,
  status: taskStatusSchema,
  deadline: isoTime,
  isOverdue: z.boolean(),
});
export type DashboardTaskItemView = z.infer<typeof dashboardTaskItemViewSchema>;

/**
 * An item of the approvals inbox (a subset of `ApprovalItemView`, same field names). It carries no amount: the title and subtitle are
 * texts the owning module wrote. `waitingFor` is set only in the Owner's read-only list (who must decide).
 */
export const dashboardApprovalItemViewSchema = z.strictObject({
  id: text(200),
  type: approvalTypeSchema,
  refId: text(100),
  refNumber: text(60).optional(),
  title: text(300),
  subtitle: text(300).optional(),
  requester: empIdSchema,
  createdAt: isoTime,
  href: notificationLinkSchema,
  waitingFor: empIdSchema.optional(),
});
export type DashboardApprovalItemView = z.infer<typeof dashboardApprovalItemViewSchema>;

/** An open security alert in a list (a subset of `SecurityAlertView`). */
export const dashboardAlertItemViewSchema = z.strictObject({
  id: z.uuid(),
  rule: text(200),
  severity: z.enum(ALERT_SEVERITIES),
  empId: empIdSchema,
  at: isoTime,
  details: z.string().max(500),
});
export type DashboardAlertItemView = z.infer<typeof dashboardAlertItemViewSchema>;

/** A person who is online now (a subset of `OnlineSessionView`). */
export const dashboardOnlineItemViewSchema = z.strictObject({
  sessionId: z.uuid(),
  empId: empIdSchema,
  since: isoTime,
  currentScreen: z.string().max(200),
  state: z.enum(['active', 'idle']),
});
export type DashboardOnlineItemView = z.infer<typeof dashboardOnlineItemViewSchema>;

/** One leave type's balance (a subset of `LeaveBalanceItem`). `null` total and remaining mean "no limit". */
export const dashboardLeaveBalanceItemViewSchema = z.strictObject({
  leaveTypeId: z.uuid(),
  key: text(60),
  name: text(100),
  paid: z.boolean(),
  color: z.string().max(30).nullable(),
  total: z.number().min(0).nullable(),
  used: z.number().min(0),
  pending: z.number().min(0),
  remaining: z.number().nullable(),
});
export type DashboardLeaveBalanceItemView = z.infer<typeof dashboardLeaveBalanceItemViewSchema>;

/** The states a person can be in on a team table (the `TeamTodayRowView` states). */
export const DASHBOARD_TEAM_TODAY_STATES = ['in', 'late', 'not_in', 'leave', 'checked_out', 'off'] as const;
export const dashboardTeamTodayStateSchema = z.enum(DASHBOARD_TEAM_TODAY_STATES);
export type DashboardTeamTodayState = z.infer<typeof dashboardTeamTodayStateSchema>;

/** One person of the team table (the same fields as `TeamTodayRowView`). */
export const dashboardTeamTodayRowViewSchema = z.strictObject({
  empId: empIdSchema,
  name: text(200),
  state: dashboardTeamTodayStateSchema,
  checkIn: isoTime.nullable(),
  checkOut: isoTime.nullable(),
  firstLogin: isoTime.nullable(),
  lateMinutes: count,
  leaveTypeName: z.string().max(100).nullable(),
  /** Worked minutes of the person's closed attendance sessions that day (docs/PLAN-ATTENDANCE-SESSIONS.md). */
  workedMinutes: count,
});
export type DashboardTeamTodayRowView = z.infer<typeof dashboardTeamTodayRowViewSchema>;

/** One person's open workload (the same fields as `WorkloadRowView`). */
export const dashboardWorkloadRowViewSchema = z.strictObject({
  empId: empIdSchema,
  openHours: z.number().min(0),
  capacity: z.number().min(0),
  openTasks: count,
});
export type DashboardWorkloadRowView = z.infer<typeof dashboardWorkloadRowViewSchema>;

/**
 * The newest payroll run, for the payroll stage widget: where it stands and how many people it holds (a subset of `PayrollRunView`
 * WITHOUT its totals: no salary amount is ever on the Home page). Strict: a run that carries `totals` or any other field is refused.
 */
export const dashboardPayrollRunViewSchema = z.strictObject({
  id: z.uuid(),
  number: text(40),
  month: monthSchema,
  stage: payrollStageSchema,
  paid: z.boolean(),
  headcount: count,
  next: z.strictObject({ action: z.enum(['calculate', 'prepare', 'review', 'approve', 'mark_paid']).nullable(), label: z.string().max(200) }),
});
export type DashboardPayrollRunView = z.infer<typeof dashboardPayrollRunViewSchema>;

// ------------------------------------------------------------------------------------------------------------- widget data

/** `check_in`: today's attendance of the viewer (a subset of `TodayResponse`; the buttons still call Module 7). */
export const DASHBOARD_ATTENDANCE_STATUSES = ['on_time', 'late', 'missed_checkout', 'absent', 'leave', 'holiday', 'weekend', 'future'] as const;
export const dashboardCheckInViewSchema = z.strictObject({
  date: daySchema,
  serverTime: isoTime,
  workingDay: z.boolean(),
  holiday: z.string().max(200).nullable(),
  leave: z.string().max(100).nullable(),
  checkIn: isoTime.nullable(),
  checkOut: isoTime.nullable(),
  lateMinutes: count,
  missedCheckout: z.boolean(),
  status: z.enum(DASHBOARD_ATTENDANCE_STATUSES),
  canCheckIn: z.boolean(),
  canCheckOut: z.boolean(),
  checkInAllowedHere: z.boolean(),
  /** Attendance sessions (docs/PLAN-ATTENDANCE-SESSIONS.md): a session is running now, and how many the work day has. */
  openSession: z.boolean(),
  sessionCount: count,
  /** Stored hours of the closed sessions; additional hours are information only. */
  workedMinutes: count,
  regularMinutes: count,
  additionalMinutes: count,
  /** Worked minutes including the running session up to serverTime (for the card only, never stored). */
  liveWorkedMinutes: count,
  /** Sessions closed by the 30-minute inactivity rule (never counted as missed check-outs). */
  autoCheckouts: count,
});
export type DashboardCheckInView = z.infer<typeof dashboardCheckInViewSchema>;

/** `my_tasks`: how many tasks are open and overdue, and the next five by deadline. */
export const dashboardMyTasksViewSchema = z
  .strictObject({ open: count, overdue: count, items: z.array(dashboardTaskItemViewSchema).max(HOME_ITEM_LIMITS.my_tasks) })
  .superRefine((v, ctx) => {
    if (v.overdue > v.open) ctx.addIssue({ code: 'custom', path: ['overdue'], message: 'Overdue tasks are some of the open ones' });
  });
export type DashboardMyTasksView = z.infer<typeof dashboardMyTasksViewSchema>;

/** `leave_balance`: the viewer's balances for the year. */
export const dashboardLeaveBalanceViewSchema = z.strictObject({
  year: z.number().int().min(2000).max(2100),
  balances: z.array(dashboardLeaveBalanceItemViewSchema).max(30),
});
export type DashboardLeaveBalanceView = z.infer<typeof dashboardLeaveBalanceViewSchema>;

/** `my_scorecard`: this month so far and the latest scorecard, the viewer's own only. */
export const dashboardScorecardViewSchema = z.strictObject({
  live: z
    .strictObject({
      month: monthSchema,
      score: z.number().min(0).max(100).nullable(),
      band: z.enum(SCORECARD_BANDS).nullable(),
      taskCount: count,
      smallSample: z.boolean(),
    })
    .nullable(),
  latest: z
    .strictObject({
      id: z.uuid(),
      month: monthSchema,
      score: z.number().min(0).max(100).nullable(),
      band: z.enum(SCORECARD_BANDS).nullable(),
      status: z.enum(SCORECARD_STATUSES),
    })
    .nullable(),
});
export type DashboardScorecardView = z.infer<typeof dashboardScorecardViewSchema>;

/** `team_kpis`: headcount, who is in, and the team's open and overdue tasks. `scope` says whose team (the card's label). */
export const DASHBOARD_TEAM_SCOPES = ['team', 'reporting_line', 'company'] as const;
export const dashboardTeamKpisViewSchema = z
  .strictObject({
    scope: z.enum(DASHBOARD_TEAM_SCOPES),
    people: count,
    presentToday: count,
    lateToday: count,
    onLeaveToday: count,
    openTasks: count,
    overdueTasks: count,
  })
  .superRefine((v, ctx) => {
    if (v.overdueTasks > v.openTasks) ctx.addIssue({ code: 'custom', path: ['overdueTasks'], message: 'Overdue tasks are some of the open ones' });
    if (v.lateToday > v.presentToday) ctx.addIssue({ code: 'custom', path: ['lateToday'], message: 'Late people are some of the people who are in' });
  });
export type DashboardTeamKpisView = z.infer<typeof dashboardTeamKpisViewSchema>;

/** `team_today`. */
export const dashboardTeamTodayViewSchema = z.strictObject({
  date: daySchema,
  workingDay: z.boolean(),
  rows: z.array(dashboardTeamTodayRowViewSchema).max(HOME_TEAM_ROWS_MAX),
});
export type DashboardTeamTodayView = z.infer<typeof dashboardTeamTodayViewSchema>;

/** `team_workload`. */
export const dashboardTeamWorkloadViewSchema = z.strictObject({ rows: z.array(dashboardWorkloadRowViewSchema).max(HOME_TEAM_ROWS_MAX) });
export type DashboardTeamWorkloadView = z.infer<typeof dashboardTeamWorkloadViewSchema>;

/** `team_overdue`: overdue tasks of the viewer's team, oldest deadline first (five shown, `total` is all of them). */
export const dashboardTeamOverdueViewSchema = z
  .strictObject({ total: count, items: z.array(dashboardTaskItemViewSchema).max(HOME_ITEM_LIMITS.team_overdue) })
  .superRefine((v, ctx) => {
    if (v.items.length > v.total) ctx.addIssue({ code: 'custom', path: ['items'], message: 'The list cannot be longer than the total' });
    if (v.items.some((t) => !t.isOverdue)) ctx.addIssue({ code: 'custom', path: ['items'], message: 'Only overdue tasks are listed' });
  });
export type DashboardTeamOverdueView = z.infer<typeof dashboardTeamOverdueViewSchema>;

/** `review_queue`: work waiting for the viewer's review (task reviews and extension requests), oldest first. */
export const dashboardReviewQueueViewSchema = z
  .strictObject({ total: count, items: z.array(dashboardApprovalItemViewSchema).max(HOME_ITEM_LIMITS.review_queue) })
  .superRefine((v, ctx) => {
    if (v.items.length > v.total) ctx.addIssue({ code: 'custom', path: ['items'], message: 'The list cannot be longer than the total' });
    if (v.items.some((i) => i.type !== 'task_review' && i.type !== 'extension')) ctx.addIssue({ code: 'custom', path: ['items'], message: 'Only task reviews and extension requests are listed' });
  });
export type DashboardReviewQueueView = z.infer<typeof dashboardReviewQueueViewSchema>;

/** The counts of an approvals list by type. */
const byType = z.partialRecord(approvalTypeSchema, count);
function sumsTo(by: Partial<Record<string, number | undefined>>, total: number): boolean {
  return Object.values(by).reduce<number>((a, b) => a + (b ?? 0), 0) === total;
}

/**
 * `approvals`: what waits for the viewer's decision (the oldest five), `byType` counts all of them, and `routedUp` is how many of the
 * viewer's own requests were sent to someone above (maker-checker).
 */
export const dashboardApprovalsViewSchema = z
  .strictObject({ total: count, byType, items: z.array(dashboardApprovalItemViewSchema).max(HOME_ITEM_LIMITS.approvals), routedUp: count })
  .superRefine((v, ctx) => {
    if (!sumsTo(v.byType, v.total)) ctx.addIssue({ code: 'custom', path: ['total'], message: 'total is the sum of the counts by type' });
    if (v.items.length > v.total) ctx.addIssue({ code: 'custom', path: ['items'], message: 'The list cannot be longer than the total' });
  });
export type DashboardApprovalsView = z.infer<typeof dashboardApprovalsViewSchema>;

/** `oversight` (the Owner, read only): everything waiting anywhere, each item with the person who must decide. */
export const dashboardOversightViewSchema = z
  .strictObject({ total: count, byType, items: z.array(dashboardApprovalItemViewSchema).max(HOME_ITEM_LIMITS.oversight) })
  .superRefine((v, ctx) => {
    if (!sumsTo(v.byType, v.total)) ctx.addIssue({ code: 'custom', path: ['total'], message: 'total is the sum of the counts by type' });
    if (v.items.length > v.total) ctx.addIssue({ code: 'custom', path: ['items'], message: 'The list cannot be longer than the total' });
    if (v.items.some((i) => i.waitingFor === undefined)) ctx.addIssue({ code: 'custom', path: ['items'], message: 'Every item says who must decide' });
  });
export type DashboardOversightView = z.infer<typeof dashboardOversightViewSchema>;

/** `security_alerts`: open alerts (the newest five) and, for people who may see it, the audit chain's state. */
export const dashboardSecurityAlertsViewSchema = z
  .strictObject({
    open: count,
    items: z.array(dashboardAlertItemViewSchema).max(HOME_ITEM_LIMITS.security_alerts),
    chain: z.strictObject({ status: auditIntegrityStatusSchema, checkedAt: isoTime.nullable() }).nullable(),
  })
  .superRefine((v, ctx) => {
    if (v.items.length > v.open) ctx.addIssue({ code: 'custom', path: ['items'], message: 'The list cannot be longer than the number of open alerts' });
  });
export type DashboardSecurityAlertsView = z.infer<typeof dashboardSecurityAlertsViewSchema>;

/** `online_now`: who is signed in (the first eight) and how many in all. */
export const dashboardOnlineNowViewSchema = z
  .strictObject({ total: count, sessions: z.array(dashboardOnlineItemViewSchema).max(HOME_ITEM_LIMITS.online_now) })
  .superRefine((v, ctx) => {
    if (v.sessions.length > v.total) ctx.addIssue({ code: 'custom', path: ['sessions'], message: 'The list cannot be longer than the total' });
  });
export type DashboardOnlineNowView = z.infer<typeof dashboardOnlineNowViewSchema>;

/** `payroll_stage`: the newest run, or null when there is none. */
export const dashboardPayrollStageViewSchema = z.strictObject({ run: dashboardPayrollRunViewSchema.nullable() });
export type DashboardPayrollStageView = z.infer<typeof dashboardPayrollStageViewSchema>;

/** The data of a widget whose module is not built yet. Whatever that module defines; an open object until then. */
const placeholderData = z.record(z.string(), z.unknown());

// -------------------------------------------------------------------------------------------------------------------- widgets

/** A widget with data: `state` is `ok` and `data` is the shape of its key. */
const okWidget = <K extends HomeWidgetKey, D extends z.ZodType>(key: K, data: D) => z.strictObject({ key: z.literal(key), state: z.literal('ok'), data });

const homeOkWidgetSchema = z.discriminatedUnion('key', [
  okWidget('check_in', dashboardCheckInViewSchema),
  okWidget('my_tasks', dashboardMyTasksViewSchema),
  okWidget('leave_balance', dashboardLeaveBalanceViewSchema),
  okWidget('my_scorecard', dashboardScorecardViewSchema),
  okWidget('announcements', placeholderData),
  okWidget('meetings', placeholderData),
  okWidget('my_sales_day', placeholderData),
  okWidget('payroll_stage', dashboardPayrollStageViewSchema),
  okWidget('billing', placeholderData),
  okWidget('team_kpis', dashboardTeamKpisViewSchema),
  okWidget('team_today', dashboardTeamTodayViewSchema),
  okWidget('team_workload', dashboardTeamWorkloadViewSchema),
  okWidget('review_queue', dashboardReviewQueueViewSchema),
  okWidget('approvals', dashboardApprovalsViewSchema),
  okWidget('security_alerts', dashboardSecurityAlertsViewSchema),
  okWidget('team_overdue', dashboardTeamOverdueViewSchema),
  okWidget('online_now', dashboardOnlineNowViewSchema),
  okWidget('backup', backupSummaryViewSchema),
  okWidget('pipeline', placeholderData),
  okWidget('oversight', dashboardOversightViewSchema),
]);

/**
 * A widget without data. `empty` = nothing to show (the screen's empty text), `unavailable` = the owning module is not built or not
 * registered (it names the module and the line to show), `error` = this widget failed or took over two seconds (the others are fine;
 * the message is generic and never carries a technical detail).
 */
export const homeNoDataWidgetSchema = z
  .strictObject({
    key: homeWidgetKeySchema,
    state: z.enum(['empty', 'unavailable', 'error']),
    module: text(60).optional(),
    message: text(HOME_MESSAGE_MAX).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.state === 'unavailable') {
      if (v.module === undefined) ctx.addIssue({ code: 'custom', path: ['module'], message: 'An unavailable widget names its module' });
      if (v.message === undefined) ctx.addIssue({ code: 'custom', path: ['message'], message: 'An unavailable widget says why' });
    }
    if (v.state === 'error' && v.message === undefined) ctx.addIssue({ code: 'custom', path: ['message'], message: 'A failed widget says so' });
    if (v.state === 'empty' && v.module !== undefined) ctx.addIssue({ code: 'custom', path: ['module'], message: 'An empty widget has no module' });
  });
export type HomeNoDataWidget = z.infer<typeof homeNoDataWidgetSchema>;

/** One widget of the answer. The finance cards (`finance_kpis`, `revenue_expense`) are not widget keys: this endpoint never returns them. */
export const homeWidgetViewSchema = z.union([homeOkWidgetSchema, homeNoDataWidgetSchema]);
export type HomeWidgetView = z.infer<typeof homeWidgetViewSchema>;

/**
 * `GET /dashboard/home` (any signed-in person; `Cache-Control: no-store`; polled, so it never keeps a session alive). The widgets are in
 * the order of the viewer's layout, each key at most once, and only keys of that layout.
 */
export const homeDashboardViewSchema = z
  .strictObject({
    variant: homeVariantSchema,
    generatedAt: isoTime,
    widgets: z.array(homeWidgetViewSchema).max(HOME_WIDGET_KEYS.length),
  })
  .superRefine((v, ctx) => {
    const layout: readonly HomeWidgetKey[] = HOME_LAYOUTS[v.variant];
    let at = 0;
    const seen = new Set<string>();
    v.widgets.forEach((w, i) => {
      if (seen.has(w.key)) ctx.addIssue({ code: 'custom', path: ['widgets', i, 'key'], message: `${w.key} appears twice` });
      seen.add(w.key);
      const found = layout.indexOf(w.key, at);
      if (found === -1) ctx.addIssue({ code: 'custom', path: ['widgets', i, 'key'], message: `${w.key} is not in the ${v.variant} layout, or is out of its order` });
      else at = found + 1;
    });
  });
export type HomeDashboardView = z.infer<typeof homeDashboardViewSchema>;
