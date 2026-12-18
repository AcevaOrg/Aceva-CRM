/**
 * What goes into each home widget, built from the views the owning modules already return (design 5.4). Pure: no Nest, no Prisma, no
 * database. Every function copies FIELD BY FIELD into the shape of the contract (`packages/contracts/src/dashboard.ts`): nothing is
 * spread, so a field the owning module adds later (an amount, a UUID of a person, a note) never reaches the home page by accident.
 * `WIDGET_DATA_SCHEMAS` is the second line of defence: the service checks every widget against its strict schema before it is sent.
 *
 * No widget carries a salary, a payslip, a journal amount or a finance figure (RECONCILIATION A.10): the payroll widget shows the stage
 * of the newest run (its schema has no `totals` at all), and the two finance cards are not widgets of this endpoint.
 */
import { z } from 'zod';
import {
  backupSummaryViewSchema,
  dashboardApprovalItemViewSchema,
  dashboardApprovalsViewSchema,
  dashboardCheckInViewSchema,
  dashboardLeaveBalanceViewSchema,
  dashboardMyTasksViewSchema,
  dashboardOnlineNowViewSchema,
  dashboardOversightViewSchema,
  dashboardPayrollStageViewSchema,
  dashboardReviewQueueViewSchema,
  dashboardScorecardViewSchema,
  dashboardSecurityAlertsViewSchema,
  dashboardTeamKpisViewSchema,
  dashboardTeamOverdueViewSchema,
  dashboardTeamTodayViewSchema,
  dashboardTeamWorkloadViewSchema,
  HOME_ITEM_LIMITS,
  HOME_TEAM_ROWS_MAX,
  type ApprovalItemView,
  type DashboardApprovalItemView,
  type DashboardTaskItemView,
  type HomeWidgetKey,
  type LeaveBalancesResponse,
  type OnlineSessionView,
  type SecurityAlertView,
  type TaskView,
  type TeamTodayResponse,
  type TodayResponse,
  type WorkloadRowView,
} from '@aceva/contracts';
import { clipText, countByType, oldestFirst } from './approval-sources';

/** The strict schema of the `data` of each widget that has data. A widget that fails its schema becomes `error`; it is never sent. */
export const WIDGET_DATA_SCHEMAS: Readonly<Partial<Record<HomeWidgetKey, z.ZodType>>> = {
  check_in: dashboardCheckInViewSchema,
  my_tasks: dashboardMyTasksViewSchema,
  leave_balance: dashboardLeaveBalanceViewSchema,
  my_scorecard: dashboardScorecardViewSchema,
  team_kpis: dashboardTeamKpisViewSchema,
  team_today: dashboardTeamTodayViewSchema,
  team_workload: dashboardTeamWorkloadViewSchema,
  team_overdue: dashboardTeamOverdueViewSchema,
  review_queue: dashboardReviewQueueViewSchema,
  approvals: dashboardApprovalsViewSchema,
  oversight: dashboardOversightViewSchema,
  security_alerts: dashboardSecurityAlertsViewSchema,
  online_now: dashboardOnlineNowViewSchema,
  // The contract's run view has no `totals` and is strict: a run that carries one (a salary amount) is refused, for everyone.
  payroll_stage: dashboardPayrollStageViewSchema,
  backup: backupSummaryViewSchema,
};

// ------------------------------------------------------------------------------------------------------------------- own widgets

export function checkInData(t: TodayResponse) {
  return {
    date: t.date,
    serverTime: t.serverTime,
    workingDay: t.workingDay,
    holiday: t.holiday,
    leave: t.leave,
    checkIn: t.checkIn,
    checkOut: t.checkOut,
    lateMinutes: t.lateMinutes,
    missedCheckout: t.missedCheckout,
    status: t.status,
    canCheckIn: t.canCheckIn,
    canCheckOut: t.canCheckOut,
    checkInAllowedHere: t.checkInAllowedHere,
    // Attendance sessions (docs/PLAN-ATTENDANCE-SESSIONS.md 7.9): counts and minutes only, never the session list or its times.
    openSession: t.openSession,
    sessionCount: t.sessions.length,
    workedMinutes: t.hours.workedMinutes,
    regularMinutes: t.hours.regularMinutes,
    additionalMinutes: t.hours.additionalMinutes,
    liveWorkedMinutes: t.liveWorkedMinutes,
    autoCheckouts: t.autoCheckouts,
  };
}

export function taskItem(t: TaskView): DashboardTaskItemView {
  return {
    id: t.id,
    number: t.number,
    title: clipText(t.title, 300) || t.number,
    assignee: t.assignee,
    priority: t.priority,
    size: t.size,
    status: t.status,
    deadline: t.deadline,
    isOverdue: t.isOverdue,
  };
}

/** Open and overdue counts, and the next five by deadline (the list arrives sorted by deadline). */
export function myTasksData(tasks: readonly TaskView[]) {
  const limit = HOME_ITEM_LIMITS.my_tasks;
  return { open: tasks.length, overdue: tasks.filter((t) => t.isOverdue).length, items: tasks.slice(0, limit).map(taskItem) };
}

export function leaveBalanceData(b: LeaveBalancesResponse) {
  return {
    year: b.year,
    balances: b.balances.map((x) => ({
      leaveTypeId: x.leaveTypeId,
      key: x.key,
      name: x.name,
      paid: x.paid,
      color: x.color,
      total: x.total,
      used: x.used,
      pending: x.pending,
      remaining: x.remaining,
    })),
  };
}

export function scorecardData(
  live: { month: string; score: number | null; band: string | null; taskCount: number; smallSample: boolean } | null,
  latest: { id: string; month: string; score: number | null; band: string | null; status: string } | null,
) {
  return {
    live: live ? { month: live.month, score: live.score, band: live.band, taskCount: live.taskCount, smallSample: live.smallSample } : null,
    latest: latest ? { id: latest.id, month: latest.month, score: latest.score, band: latest.band, status: latest.status } : null,
  };
}

// ------------------------------------------------------------------------------------------------------------------ team widgets

const PRESENT_STATES: readonly string[] = ['in', 'late', 'checked_out'];

/** `people` is the headcount below the viewer; the rest is counted from the team table and the team's tasks. */
export function teamKpisData(
  scope: 'team' | 'reporting_line' | 'company',
  people: number,
  today: TeamTodayResponse,
  tasks: readonly Pick<TaskView, 'isOverdue'>[],
) {
  const presentToday = today.rows.filter((r) => PRESENT_STATES.includes(r.state)).length;
  return {
    scope,
    people,
    presentToday,
    // "late" is counted among the people who are in: a person who checked in late and out again is still late.
    lateToday: today.rows.filter((r) => PRESENT_STATES.includes(r.state) && r.lateMinutes > 0).length,
    onLeaveToday: today.rows.filter((r) => r.state === 'leave').length,
    openTasks: tasks.length,
    overdueTasks: tasks.filter((t) => t.isOverdue).length,
  };
}

export function teamTodayData(t: TeamTodayResponse) {
  return {
    date: t.date,
    workingDay: t.workingDay,
    rows: t.rows.slice(0, HOME_TEAM_ROWS_MAX).map((r) => ({
      empId: r.empId,
      name: r.name,
      state: r.state,
      checkIn: r.checkIn,
      checkOut: r.checkOut,
      firstLogin: r.firstLogin,
      lateMinutes: r.lateMinutes,
      leaveTypeName: r.leaveTypeName,
      workedMinutes: r.workedMinutes,
    })),
  };
}

export function teamWorkloadData(rows: readonly WorkloadRowView[]) {
  return { rows: rows.slice(0, HOME_TEAM_ROWS_MAX).map((r) => ({ empId: r.empId, openHours: r.openHours, capacity: r.capacity, openTasks: r.openTasks })) };
}

/** The overdue tasks of the team, the oldest deadline first; five shown, `total` is all of them. */
export function teamOverdueData(tasks: readonly TaskView[]) {
  const overdue = tasks.filter((t) => t.isOverdue).sort((a, b) => a.deadline.localeCompare(b.deadline));
  return { total: overdue.length, items: overdue.slice(0, HOME_ITEM_LIMITS.team_overdue).map(taskItem) };
}

// -------------------------------------------------------------------------------------------------------------- approval widgets

/**
 * The inbox types whose owning module writes the money into the subtitle (Module 15: the value of a Won deal, the amount of a
 * commission line). No amount is ever on the home page, so the subtitle of these is left out; the approvals screen shows it.
 */
const SUBTITLE_HAS_AMOUNT: ReadonlySet<ApprovalItemView['type']> = new Set(['won_deal', 'commission']);

/** One inbox item as the home page shows it; `null` when it does not fit the contract (it is left out, never sent half-wrong). */
export function approvalItem(item: ApprovalItemView, withWaitingFor: boolean): DashboardApprovalItemView | null {
  const parsed = dashboardApprovalItemViewSchema.safeParse({
    id: item.id,
    type: item.type,
    refId: item.refId,
    ...(item.refNumber ? { refNumber: clipText(item.refNumber, 60) } : {}),
    title: clipText(item.title, 300) || item.refNumber || item.id,
    ...(item.subtitle && !SUBTITLE_HAS_AMOUNT.has(item.type) ? { subtitle: clipText(item.subtitle, 300) } : {}),
    requester: item.requester,
    createdAt: item.createdAt,
    href: item.href,
    ...(withWaitingFor && item.waitingFor ? { waitingFor: item.waitingFor } : {}),
  });
  return parsed.success ? parsed.data : null;
}

/** The fitting items, oldest first. In an oversight list every item says who must decide, so one without that is left out. */
function fittingItems(items: readonly ApprovalItemView[], oversight: boolean): DashboardApprovalItemView[] {
  const out: DashboardApprovalItemView[] = [];
  for (const item of oldestFirst(items)) {
    if (oversight && !item.waitingFor) continue;
    const mapped = approvalItem(item, oversight);
    if (mapped) out.push(mapped);
  }
  return out;
}

/** `review_queue`: task reviews and extension requests waiting for the viewer, oldest first. */
export function reviewQueueData(items: readonly ApprovalItemView[]) {
  const mine = fittingItems(items.filter((i) => i.type === 'task_review' || i.type === 'extension'), false);
  return { total: mine.length, items: mine.slice(0, HOME_ITEM_LIMITS.review_queue) };
}

/** `approvals`: everything waiting for the viewer (the oldest five), counted by type; `routedUp` as the inbox counted it. */
export function approvalsData(items: readonly ApprovalItemView[], routedUp: number) {
  const all = fittingItems(items, false);
  return { total: all.length, byType: countByType(all), items: all.slice(0, HOME_ITEM_LIMITS.approvals), routedUp };
}

/** `oversight`: everything waiting for somebody below the viewer, read only; every item says who must decide. */
export function oversightData(items: readonly ApprovalItemView[]) {
  const all = fittingItems(items, true);
  return { total: all.length, byType: countByType(all), items: all.slice(0, HOME_ITEM_LIMITS.oversight) };
}

// ------------------------------------------------------------------------------------------------------- security and system widgets

export function alertItem(a: SecurityAlertView) {
  return { id: a.id, rule: clipText(a.rule, 200) || a.id, severity: a.severity, empId: a.empId, at: a.at, details: clipText(a.details, 500) };
}

/** An audit check row as the chain status: `ok` or `broken`, and when it was checked. */
export function chainData(check: { ok: boolean; checkedAt: Date } | null): { status: 'ok' | 'broken'; checkedAt: string } | null {
  return check ? { status: check.ok ? 'ok' : 'broken', checkedAt: check.checkedAt.toISOString() } : null;
}

/** The open alerts (newest first, five shown) and the chain state. */
export function securityAlertsData(open: readonly SecurityAlertView[], chain: ReturnType<typeof chainData>) {
  const newest = [...open].sort((a, b) => b.at.localeCompare(a.at));
  return { open: open.length, items: newest.slice(0, HOME_ITEM_LIMITS.security_alerts).map(alertItem), chain };
}

export function onlineNowData(sessions: readonly OnlineSessionView[]) {
  return {
    total: sessions.length,
    sessions: sessions.slice(0, HOME_ITEM_LIMITS.online_now).map((s) => ({
      sessionId: s.sessionId,
      empId: s.empId,
      since: s.since,
      currentScreen: clipText(s.currentScreen, 200) || '—',
      state: s.state,
    })),
  };
}

/** The part of a payroll run the home page shows: where it stands. No salary, no total, no name of a person (see `WIDGET_DATA_SCHEMAS`). */
export function payrollStageData(
  run: { id: string; number: string; month: string; stage: string; paid: boolean; headcount: number; next: { action: string | null; label: string } } | null,
) {
  if (!run) return { run: null };
  return {
    run: {
      id: run.id,
      number: run.number,
      month: run.month,
      stage: run.stage,
      paid: run.paid,
      headcount: run.headcount,
      next: { action: run.next.action, label: clipText(run.next.label, 200) },
    },
  };
}

/** The compact backup status of the home page (the contract's summary). */
export function backupSummaryData(s: {
  configured: boolean;
  offsite: boolean;
  lastBackupAt: string | null;
  ok: boolean;
  nextBackupAt: string | null;
  dailyCopies: number;
  monthlyCopies: number;
  running: boolean;
  lastRestoreTest: { at: string; ok: boolean } | null;
}) {
  return {
    configured: s.configured,
    offsite: s.offsite,
    lastBackupAt: s.lastBackupAt,
    ok: s.ok,
    nextBackupAt: s.nextBackupAt,
    dailyCopies: s.dailyCopies,
    monthlyCopies: s.monthlyCopies,
    running: s.running,
    lastRestoreTest: s.lastRestoreTest ? { at: s.lastRestoreTest.at, ok: s.lastRestoreTest.ok } : null,
  };
}
