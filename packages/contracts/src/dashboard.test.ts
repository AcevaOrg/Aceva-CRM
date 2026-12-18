import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as dashboard from './dashboard';
import * as everything from './index';
import {
  HOME_FINANCE_WIDGET_KEYS,
  HOME_ITEM_LIMITS,
  HOME_LAYOUTS,
  HOME_MESSAGE_MAX,
  HOME_PLACEHOLDER_MODULES,
  HOME_ROLE_VARIANTS,
  HOME_TEAM_ROWS_MAX,
  HOME_VARIANTS,
  HOME_WIDGET_KEYS,
  HOME_WIDGET_STATES,
  dashboardAlertItemViewSchema,
  dashboardApprovalItemViewSchema,
  dashboardApprovalsViewSchema,
  dashboardCheckInViewSchema,
  dashboardLeaveBalanceItemViewSchema,
  dashboardLeaveBalanceViewSchema,
  dashboardMyTasksViewSchema,
  dashboardOnlineItemViewSchema,
  dashboardOnlineNowViewSchema,
  dashboardOversightViewSchema,
  dashboardPayrollRunViewSchema,
  dashboardPayrollStageViewSchema,
  dashboardReviewQueueViewSchema,
  dashboardScorecardViewSchema,
  dashboardSecurityAlertsViewSchema,
  dashboardTaskItemViewSchema,
  dashboardTeamKpisViewSchema,
  dashboardTeamOverdueViewSchema,
  dashboardTeamTodayRowViewSchema,
  dashboardTeamTodayViewSchema,
  dashboardTeamWorkloadViewSchema,
  dashboardWorkloadRowViewSchema,
  homeDashboardViewSchema,
  homeNoDataWidgetSchema,
  homeUnavailableWidget,
  homeVariantForRole,
  homeVariantSchema,
  homeWidgetKeySchema,
  homeWidgetViewSchema,
  type HomeVariant,
  type HomeWidgetKey,
} from './dashboard';

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(true);
const bad = (schema: { safeParse: (v: unknown) => { success: boolean } }, value: unknown) => expect(schema.safeParse(value).success).toBe(false);
function paths(schema: { safeParse: (v: unknown) => { success: boolean; error?: { issues: Array<{ path: PropertyKey[] }> } } }, value: unknown): string[] {
  const r = schema.safeParse(value);
  return r.success ? [] : (r.error?.issues ?? []).map((i) => i.path.join('.'));
}

const ID = '3f2b8c1e-5d4a-4b6f-9a0e-1c2d3e4f5a6b';
const NOW = '2026-11-20T09:05:00.000Z';

// ---------------------------------------------------------------------------------------------------------------- samples

const task = { id: ID, number: 'TSK-0123', title: 'Org chart tree component', assignee: 'ACV-0007', priority: 'high', size: 'M', status: 'in_progress', deadline: '2026-11-27T12:00:00.000Z', isOverdue: false };
const overdueTask = { ...task, status: 'assigned', deadline: '2026-11-18T12:00:00.000Z', isOverdue: true };
const reviewItem = { id: `task_review:${ID}`, type: 'task_review', refId: ID, refNumber: 'TSK-0123', title: 'Review: Org chart tree component', subtitle: 'Submitted by ACV-0007', requester: 'ACV-0007', createdAt: NOW, href: `/tasks/${ID}` };
const journalItem = { id: `journal_entry:${ID}`, type: 'journal_entry', refId: 'JE-2026-0311', title: 'Entry JE-2026-0311 waits for approval', requester: 'ACV-0010', createdAt: NOW, href: '/finance/ledger/JE-2026-0311' };
const alertItem = { id: ID, rule: 'Login from a new device', severity: 'medium', empId: 'ACV-0011', at: NOW, details: 'New device in Karachi' };
const sessionItem = { sessionId: ID, empId: 'ACV-0007', since: NOW, currentScreen: '/tasks', state: 'active' };
const leaveItem = { leaveTypeId: ID, key: 'casual', name: 'Casual', paid: true, color: '#3b82f6', total: 10, used: 2, pending: 1, remaining: 7 };
const teamRow = { empId: 'ACV-0007', name: 'Hamza Qureshi', state: 'in', checkIn: NOW, checkOut: null, firstLogin: NOW, lateMinutes: 0, leaveTypeName: null, workedMinutes: 0 };
const workRow = { empId: 'ACV-0007', openHours: 21.5, capacity: 40, openTasks: 4 };
const payrollRun = { id: ID, number: 'PR-2026-11', month: '2026-11', stage: 'prepared', paid: false, headcount: 12, next: { action: 'review', label: 'Review the run' } };
const backupSummary = { configured: true, offsite: false, lastBackupAt: NOW, ok: true, nextBackupAt: '2026-11-21T21:00:00.000Z', dailyCopies: 30, monthlyCopies: 4, running: false, lastRestoreTest: { at: NOW, ok: true } };
const checkIn = { date: '2026-11-20', serverTime: NOW, workingDay: true, holiday: null, leave: null, checkIn: NOW, checkOut: null, lateMinutes: 0, missedCheckout: false, status: 'on_time', canCheckIn: false, canCheckOut: true, checkInAllowedHere: true, openSession: true, sessionCount: 2, workedMinutes: 240, regularMinutes: 240, additionalMinutes: 0, liveWorkedMinutes: 275, autoCheckouts: 1 };

/** A valid `data` for every key. */
const OK_DATA: Record<HomeWidgetKey, unknown> = {
  check_in: checkIn,
  my_tasks: { open: 7, overdue: 1, items: [task, overdueTask] },
  leave_balance: { year: 2026, balances: [leaveItem, { ...leaveItem, key: 'annual', name: 'Annual', total: null, remaining: null }] },
  my_scorecard: { live: { month: '2026-11', score: 82.5, band: 'good', taskCount: 9, smallSample: false }, latest: { id: ID, month: '2026-10', score: 78, band: 'good', status: 'released' } },
  announcements: {},
  meetings: { items: [] },
  my_sales_day: {},
  payroll_stage: { run: payrollRun },
  billing: {},
  team_kpis: { scope: 'team', people: 9, presentToday: 7, lateToday: 1, onLeaveToday: 1, openTasks: 31, overdueTasks: 3 },
  team_today: { date: '2026-11-20', workingDay: true, rows: [teamRow] },
  team_workload: { rows: [workRow] },
  review_queue: { total: 2, items: [reviewItem] },
  approvals: { total: 3, byType: { journal_entry: 2, leave: 1 }, items: [journalItem, reviewItem], routedUp: 0 },
  security_alerts: { open: 1, items: [alertItem], chain: { status: 'ok', checkedAt: NOW } },
  team_overdue: { total: 1, items: [overdueTask] },
  online_now: { total: 5, sessions: [sessionItem] },
  backup: backupSummary,
  pipeline: {},
  oversight: { total: 2, byType: { journal_entry: 1, payroll: 1 }, items: [{ ...journalItem, waitingFor: 'ACV-0003' }, { ...journalItem, id: 'payroll:x', type: 'payroll', refId: 'PR-2026-11', waitingFor: 'ACV-0003' }] },
};
const okWidget = (key: HomeWidgetKey) => ({ key, state: 'ok', data: OK_DATA[key] });
const placeholder = (key: HomeWidgetKey) => ({ key, state: 'unavailable', module: HOME_PLACEHOLDER_MODULES[key as keyof typeof HOME_PLACEHOLDER_MODULES] ?? 'Module 14', message: 'Available when Module 14 is switched on' });
const widgetFor = (key: HomeWidgetKey) => (key in HOME_PLACEHOLDER_MODULES ? placeholder(key) : okWidget(key));
const responseFor = (variant: HomeVariant, keys: readonly HomeWidgetKey[] = HOME_LAYOUTS[variant]) => ({ variant, generatedAt: NOW, widgets: keys.map(widgetFor) });

// ------------------------------------------------------------------------------------------------------------ the layouts

describe('variants and roles', () => {
  it('has one layout per role of the structure', () => {
    expect([...HOME_VARIANTS]).toEqual(['executive', 'director', 'cto', 'sales', 'finance', 'employee']);
    for (const v of HOME_VARIANTS) ok(homeVariantSchema, v);
    for (const v of ['owner', 'developer', 'Executive', '']) bad(homeVariantSchema, v);
    expect(Object.keys(HOME_LAYOUTS).sort()).toEqual([...HOME_VARIANTS].sort());
  });
  it('maps the role keys: Owner to executive, Developer (role key employee) to employee', () => {
    expect(HOME_ROLE_VARIANTS).toEqual({ owner: 'executive', director: 'director', cto: 'cto', sales: 'sales', finance: 'finance', employee: 'employee' });
    expect(homeVariantForRole('owner')).toBe('executive');
    for (const r of ['director', 'cto', 'sales', 'finance', 'employee']) expect(homeVariantForRole(r)).toBe(r);
  });
  it('gives an unknown or odd role key the Developer layout', () => {
    for (const r of ['', 'sqa', 'intern', 'OWNER', '__proto__', 'constructor', 'toString', 'hasOwnProperty']) expect(homeVariantForRole(r)).toBe('employee');
  });
});

describe('widget keys and layouts', () => {
  it('has the 20 non-finance widget keys', () => {
    expect(HOME_WIDGET_KEYS).toHaveLength(20);
    expect(new Set(HOME_WIDGET_KEYS).size).toBe(20);
    for (const k of HOME_WIDGET_KEYS) ok(homeWidgetKeySchema, k);
  });
  it('has NO finance KPI widget: finance_kpis and revenue_expense are not keys (RECONCILIATION A.10)', () => {
    expect([...HOME_FINANCE_WIDGET_KEYS]).toEqual(['finance_kpis', 'revenue_expense']);
    for (const k of HOME_FINANCE_WIDGET_KEYS) {
      bad(homeWidgetKeySchema, k);
      expect(HOME_WIDGET_KEYS as readonly string[]).not.toContain(k);
      for (const v of HOME_VARIANTS) expect(HOME_LAYOUTS[v] as readonly string[], `${v} ${k}`).not.toContain(k);
      bad(homeWidgetViewSchema, { key: k, state: 'ok', data: {} });
      bad(homeWidgetViewSchema, { key: k, state: 'unavailable', module: 'Module 11', message: 'later' });
      bad(homeWidgetViewSchema, { key: k, state: 'empty' });
      bad(homeDashboardViewSchema, { variant: 'finance', generatedAt: NOW, widgets: [{ key: k, state: 'empty' }] });
    }
  });
  it('lists, per layout, the exact widgets in order (the screen\'s layouts without the two finance cards)', () => {
    expect(HOME_LAYOUTS.employee).toEqual(['check_in', 'my_tasks', 'leave_balance', 'my_scorecard', 'announcements', 'meetings']);
    expect(HOME_LAYOUTS.sales).toEqual(['check_in', 'my_sales_day', 'my_tasks', 'announcements', 'leave_balance', 'my_scorecard']);
    expect(HOME_LAYOUTS.finance).toEqual(['check_in', 'my_tasks', 'payroll_stage', 'billing', 'leave_balance', 'announcements']);
    expect(HOME_LAYOUTS.cto).toEqual(['check_in', 'team_kpis', 'team_today', 'team_workload', 'review_queue', 'approvals', 'security_alerts', 'team_overdue', 'online_now', 'backup']);
    expect(HOME_LAYOUTS.director).toEqual(['check_in', 'team_kpis', 'approvals', 'payroll_stage', 'pipeline', 'billing', 'team_today', 'my_sales_day']);
    expect(HOME_LAYOUTS.executive).toEqual(['team_kpis', 'oversight', 'payroll_stage', 'pipeline', 'security_alerts', 'online_now', 'billing', 'backup']);
  });
  it('uses only known keys, each at most once per layout, and every key in some layout', () => {
    const used = new Set<string>();
    for (const v of HOME_VARIANTS) {
      const keys: readonly string[] = HOME_LAYOUTS[v];
      expect(new Set(keys).size, v).toBe(keys.length);
      for (const k of keys) {
        expect(HOME_WIDGET_KEYS as readonly string[], `${v} ${k}`).toContain(k);
        used.add(k);
      }
    }
    expect([...used].sort()).toEqual([...HOME_WIDGET_KEYS].sort());
  });
  it('keeps the Developer layout free of finance, team and security widgets', () => {
    for (const k of ['payroll_stage', 'billing', 'team_kpis', 'team_today', 'team_workload', 'team_overdue', 'review_queue', 'approvals', 'oversight', 'security_alerts', 'online_now', 'backup', 'pipeline']) expect(HOME_LAYOUTS.employee as readonly string[], k).not.toContain(k);
    for (const k of ['payroll_stage', 'billing', 'team_kpis', 'approvals', 'oversight', 'security_alerts', 'online_now', 'backup', 'pipeline']) expect(HOME_LAYOUTS.sales as readonly string[], k).not.toContain(k);
  });
  it('shows the read-only oversight list to the Owner alone, and the Director\'s approvals to the Director and the CTO', () => {
    for (const v of HOME_VARIANTS.filter((x) => x !== 'executive')) expect(HOME_LAYOUTS[v] as readonly string[], v).not.toContain('oversight');
    expect(HOME_LAYOUTS.executive as readonly string[]).toContain('oversight');
    expect(HOME_LAYOUTS.executive as readonly string[]).not.toContain('approvals');
    expect(HOME_LAYOUTS.director as readonly string[]).toContain('approvals');
    expect(HOME_LAYOUTS.cto as readonly string[]).toContain('approvals');
    expect(HOME_LAYOUTS.finance as readonly string[]).not.toContain('approvals');
  });
  it('gives the CTO no finance widget at all', () => {
    expect(HOME_LAYOUTS.cto as readonly string[]).not.toContain('payroll_stage');
    expect(HOME_LAYOUTS.cto as readonly string[]).not.toContain('billing');
  });
  it('matches the screen: the same widgets in the same order (frontend/src/features/home/components/home-layouts.tsx)', () => {
    const file = join(__dirname, '../../../frontend/src/features/home/components/home-layouts.tsx');
    if (!existsSync(file)) return;
    const component: Record<string, HomeWidgetKey | null> = {
      CheckInCard: 'check_in',
      MyTasksWidget: 'my_tasks',
      LeaveBalanceWidget: 'leave_balance',
      PerformanceWidget: 'my_scorecard',
      AnnouncementsWidget: 'announcements',
      MeetingsWidget: 'meetings',
      MySalesDayWidget: 'my_sales_day',
      PayrollStageWidget: 'payroll_stage',
      BillingWidget: 'billing',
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
      FinanceKpiRow: null,
      RevenueExpenseWidget: null,
    };
    const text = readFileSync(file, 'utf8');
    const body = text.slice(text.indexOf('export function HomeLayout'));
    const blocks = body.split(/case "(\w+)":/).slice(1);
    const found: Record<string, string[]> = {};
    for (let i = 0; i < blocks.length; i += 2) {
      const name = blocks[i]!;
      const tags = [...blocks[i + 1]!.matchAll(/<([A-Z][A-Za-z]+)/g)].map((m) => m[1]!).filter((t) => t in component);
      const keys = tags.map((t) => component[t]).filter((k): k is HomeWidgetKey => k !== null);
      // "executive" shares its block with the default case, which has no body of its own
      found[name] = (found[name] ?? []).concat(keys);
    }
    expect(Object.keys(found).sort()).toEqual([...HOME_VARIANTS].sort());
    for (const v of HOME_VARIANTS) expect(found[v], v).toEqual([...HOME_LAYOUTS[v]]);
  });
});

describe('widgets whose module is not built yet', () => {
  it('names the module of each placeholder', () => {
    expect(HOME_PLACEHOLDER_MODULES).toEqual({ announcements: 'Module 14', meetings: 'Module 14', billing: 'Module 13', my_sales_day: 'Module 15', pipeline: 'Module 15' });
  });
  it('builds the unavailable answer with the module and the line the screen shows', () => {
    expect(homeUnavailableWidget('billing')).toEqual({ key: 'billing', state: 'unavailable', module: 'Module 13', message: 'Available when Module 13 is switched on' });
    for (const key of Object.keys(HOME_PLACEHOLDER_MODULES) as Array<keyof typeof HOME_PLACEHOLDER_MODULES>) ok(homeWidgetViewSchema, homeUnavailableWidget(key));
  });
});

// ------------------------------------------------------------------------------------------------------------ item views

describe('item views', () => {
  it('task item: a subset of TaskView, with no description, checklist or internal user id', () => {
    ok(dashboardTaskItemViewSchema, task);
    for (const patch of [{ id: 'x' }, { assignee: ID }, { assignee: 'ACV-3' }, { priority: 'asap' }, { size: 'XXL' }, { status: 'late' }, { deadline: 'friday' }, { isOverdue: 'no' }, { title: '' }, { title: 'x'.repeat(301) }, { description: 'text' }, { assignedBy: 'ACV-0003' }]) bad(dashboardTaskItemViewSchema, { ...task, ...patch });
    ok(dashboardTaskItemViewSchema, { ...task, title: 'Fix <b>login</b> "now"; DROP TABLE tasks;--' }); // text: shown escaped
  });
  it('approval item: a subset of ApprovalItemView with an app link, no amount', () => {
    ok(dashboardApprovalItemViewSchema, reviewItem);
    ok(dashboardApprovalItemViewSchema, journalItem);
    ok(dashboardApprovalItemViewSchema, { ...journalItem, waitingFor: 'ACV-0003' });
    for (const type of ['task_review', 'extension', 'leave', 'attendance_correction', 'journal_entry', 'payroll', 'month_close', 'commission', 'won_deal', 'scorecard', 'dispute']) ok(dashboardApprovalItemViewSchema, { ...journalItem, type });
    for (const patch of [{ type: 'hire' }, { href: 'https://evil.example/approve' }, { href: '//evil.example' }, { href: 'approvals' }, { href: 'javascript:alert(1)' }, { requester: ID }, { createdAt: 'x' }, { title: '' }, { amount: '500000.00' }, { needsStepUp: true }, { waitingFor: 'ACV-3' }]) bad(dashboardApprovalItemViewSchema, { ...journalItem, ...patch });
  });
  it('alert item and online item', () => {
    ok(dashboardAlertItemViewSchema, alertItem);
    for (const severity of ['low', 'medium', 'high']) ok(dashboardAlertItemViewSchema, { ...alertItem, severity });
    for (const patch of [{ severity: 'critical' }, { id: 'x' }, { empId: 'x' }, { details: 'x'.repeat(501) }, { status: 'open' }]) bad(dashboardAlertItemViewSchema, { ...alertItem, ...patch });
    ok(dashboardOnlineItemViewSchema, sessionItem);
    ok(dashboardOnlineItemViewSchema, { ...sessionItem, state: 'idle' });
    for (const patch of [{ state: 'away' }, { sessionId: 'x' }, { currentScreen: 'x'.repeat(201) }, { device: 'Chrome' }, { city: 'Karachi' }]) bad(dashboardOnlineItemViewSchema, { ...sessionItem, ...patch });
  });
  it('leave balance item: no limit is null', () => {
    ok(dashboardLeaveBalanceItemViewSchema, leaveItem);
    ok(dashboardLeaveBalanceItemViewSchema, { ...leaveItem, total: null, remaining: null, color: null });
    ok(dashboardLeaveBalanceItemViewSchema, { ...leaveItem, used: 1.5, pending: 0.5, remaining: 8 });
    for (const patch of [{ used: -1 }, { pending: -0.5 }, { total: -2 }, { leaveTypeId: 'x' }, { paid: 'yes' }, { name: '' }]) bad(dashboardLeaveBalanceItemViewSchema, { ...leaveItem, ...patch });
  });
  it('team row and workload row', () => {
    ok(dashboardTeamTodayRowViewSchema, teamRow);
    ok(dashboardTeamTodayRowViewSchema, { ...teamRow, state: 'leave', checkIn: null, firstLogin: null, leaveTypeName: 'Annual' });
    for (const state of ['in', 'late', 'not_in', 'leave', 'checked_out', 'off']) ok(dashboardTeamTodayRowViewSchema, { ...teamRow, state });
    for (const patch of [{ state: 'absent' }, { empId: ID }, { lateMinutes: -1 }, { checkIn: 'x' }, { name: '' }, { salary: '1' }]) bad(dashboardTeamTodayRowViewSchema, { ...teamRow, ...patch });
    ok(dashboardWorkloadRowViewSchema, workRow);
    for (const patch of [{ openHours: -1 }, { capacity: -1 }, { openTasks: 1.5 }, { empId: 'x' }]) bad(dashboardWorkloadRowViewSchema, { ...workRow, ...patch });
  });
  it('payroll run: where it stands and how many people, no bank, no person, no ledger entry', () => {
    ok(dashboardPayrollRunViewSchema, payrollRun);
    ok(dashboardPayrollRunViewSchema, { ...payrollRun, stage: 'approved', paid: true, next: { action: null, label: 'Done for this month' } });
    for (const stage of ['draft', 'calculated', 'prepared', 'reviewed', 'approved']) ok(dashboardPayrollRunViewSchema, { ...payrollRun, stage });
    for (const patch of [{ stage: 'paid' }, { month: '2026-13' }, { id: 'x' }, { headcount: -1 }, { next: { action: 'pay', label: 'x' } }, { preparedBy: { empId: 'ACV-0010' } }, { missingPay: [] }, { salaryEntry: null }]) bad(dashboardPayrollRunViewSchema, { ...payrollRun, ...patch });
  });
  it('rejects every amount on the payroll run: totals of any shape, and any money field', () => {
    for (const patch of [
      { totals: { currency: 'PKR', net: '1850000.00' } },
      { totals: { currency: 'PKR', net: '0.00' } },
      { totals: {} },
      { totals: null },
      { net: '1850000.00' },
      { netPay: '1850000.00' },
      { gross: '2000000.00' },
      { amount: '1850000.00' },
      { totalBase: '1850000.00' },
    ]) bad(dashboardPayrollRunViewSchema, { ...payrollRun, ...patch });
    bad(dashboardPayrollStageViewSchema, { run: { ...payrollRun, totals: { currency: 'PKR', net: '1850000.00' } } });
    bad(dashboardPayrollStageViewSchema, { run: payrollRun, totals: { currency: 'PKR', net: '1850000.00' } });
    // through the whole home answer too
    const home = { variant: 'finance', generatedAt: NOW, widgets: [{ key: 'payroll_stage', state: 'ok', data: { run: payrollRun } }] };
    ok(homeDashboardViewSchema, home);
    bad(homeDashboardViewSchema, { ...home, widgets: [{ key: 'payroll_stage', state: 'ok', data: { run: { ...payrollRun, totals: { currency: 'PKR', net: '1850000.00' } } } }] });
  });
});

// ------------------------------------------------------------------------------------------------------------ widget data

describe('widget data', () => {
  it('check_in: today\'s attendance', () => {
    ok(dashboardCheckInViewSchema, checkIn);
    ok(dashboardCheckInViewSchema, { ...checkIn, workingDay: false, holiday: 'Kashmir Day', checkIn: null, checkOut: null, status: 'holiday', canCheckIn: false, canCheckOut: false });
    for (const status of ['on_time', 'late', 'missed_checkout', 'absent', 'leave', 'holiday', 'weekend', 'future']) ok(dashboardCheckInViewSchema, { ...checkIn, status });
    for (const patch of [{ status: 'present' }, { date: '20-11-2026' }, { serverTime: 'x' }, { lateMinutes: -5 }, { canCheckIn: 'yes' }, { empId: 'ACV-0007' }, { schedule: null }, { workedMinutes: -1 }, { autoCheckouts: 1.5 }, { openSession: 'yes' }]) bad(dashboardCheckInViewSchema, { ...checkIn, ...patch });
  });
  it('my_tasks: counts and at most five items; overdue is some of open', () => {
    ok(dashboardMyTasksViewSchema, OK_DATA.my_tasks);
    ok(dashboardMyTasksViewSchema, { open: 0, overdue: 0, items: [] });
    expect(paths(dashboardMyTasksViewSchema, { open: 1, overdue: 2, items: [] })).toEqual(['overdue']);
    ok(dashboardMyTasksViewSchema, { open: 9, overdue: 0, items: Array.from({ length: HOME_ITEM_LIMITS.my_tasks }, () => task) });
    bad(dashboardMyTasksViewSchema, { open: 9, overdue: 0, items: Array.from({ length: HOME_ITEM_LIMITS.my_tasks + 1 }, () => task) });
  });
  it('leave_balance: a year and at most 30 types', () => {
    ok(dashboardLeaveBalanceViewSchema, OK_DATA.leave_balance);
    ok(dashboardLeaveBalanceViewSchema, { year: 2026, balances: [] });
    bad(dashboardLeaveBalanceViewSchema, { year: 1999, balances: [] });
    bad(dashboardLeaveBalanceViewSchema, { year: 2026, balances: Array.from({ length: 31 }, () => leaveItem) });
    bad(dashboardLeaveBalanceViewSchema, { year: 2026, empId: 'ACV-0007', balances: [] });
  });
  it('my_scorecard: this month so far and the latest, own only', () => {
    ok(dashboardScorecardViewSchema, OK_DATA.my_scorecard);
    ok(dashboardScorecardViewSchema, { live: null, latest: null });
    ok(dashboardScorecardViewSchema, { live: { month: '2026-11', score: null, band: null, taskCount: 0, smallSample: true }, latest: null });
    for (const band of ['excellent', 'good', 'needs_improvement', 'poor']) ok(dashboardScorecardViewSchema, { live: { month: '2026-11', score: 50, band, taskCount: 4, smallSample: false }, latest: null });
    for (const status of ['draft', 'released', 'acknowledged']) ok(dashboardScorecardViewSchema, { live: null, latest: { id: ID, month: '2026-10', score: 60, band: 'good', status } });
    bad(dashboardScorecardViewSchema, { live: { month: '2026-11', score: 101, band: 'good', taskCount: 4, smallSample: false }, latest: null });
    bad(dashboardScorecardViewSchema, { live: { month: '2026-11', score: -1, band: 'good', taskCount: 4, smallSample: false }, latest: null });
    bad(dashboardScorecardViewSchema, { live: { month: '2026-11', score: 50, band: 'great', taskCount: 4, smallSample: false }, latest: null });
    bad(dashboardScorecardViewSchema, { live: null, latest: { id: ID, month: '2026-10', score: 60, band: 'good', status: 'archived' } });
    bad(dashboardScorecardViewSchema, { live: null });
    bad(dashboardScorecardViewSchema, { live: null, latest: null, team: [] });
  });
  it('team_kpis: overdue is some of open, late is some of present', () => {
    ok(dashboardTeamKpisViewSchema, OK_DATA.team_kpis);
    for (const scope of ['team', 'reporting_line', 'company']) ok(dashboardTeamKpisViewSchema, { ...(OK_DATA.team_kpis as object), scope });
    expect(paths(dashboardTeamKpisViewSchema, { ...(OK_DATA.team_kpis as object), overdueTasks: 40 })).toEqual(['overdueTasks']);
    expect(paths(dashboardTeamKpisViewSchema, { ...(OK_DATA.team_kpis as object), lateToday: 8 })).toEqual(['lateToday']);
    bad(dashboardTeamKpisViewSchema, { ...(OK_DATA.team_kpis as object), scope: 'everyone' });
    bad(dashboardTeamKpisViewSchema, { ...(OK_DATA.team_kpis as object), people: -1 });
  });
  it('team_today and team_workload: at most 500 rows', () => {
    ok(dashboardTeamTodayViewSchema, OK_DATA.team_today);
    ok(dashboardTeamTodayViewSchema, { date: '2026-11-22', workingDay: false, rows: [] });
    ok(dashboardTeamTodayViewSchema, { date: '2026-11-20', workingDay: true, rows: Array.from({ length: HOME_TEAM_ROWS_MAX }, () => teamRow) });
    bad(dashboardTeamTodayViewSchema, { date: '2026-11-20', workingDay: true, rows: Array.from({ length: HOME_TEAM_ROWS_MAX + 1 }, () => teamRow) });
    ok(dashboardTeamWorkloadViewSchema, OK_DATA.team_workload);
    bad(dashboardTeamWorkloadViewSchema, { rows: Array.from({ length: HOME_TEAM_ROWS_MAX + 1 }, () => workRow) });
    bad(dashboardTeamWorkloadViewSchema, [workRow]); // an object with rows, not a bare list
  });
  it('team_overdue: only overdue tasks, never more than the total, at most five', () => {
    ok(dashboardTeamOverdueViewSchema, OK_DATA.team_overdue);
    ok(dashboardTeamOverdueViewSchema, { total: 0, items: [] });
    expect(paths(dashboardTeamOverdueViewSchema, { total: 1, items: [task] })).toEqual(['items']);
    expect(paths(dashboardTeamOverdueViewSchema, { total: 0, items: [overdueTask] })).toEqual(['items']);
    bad(dashboardTeamOverdueViewSchema, { total: 9, items: Array.from({ length: 6 }, () => overdueTask) });
  });
  it('review_queue: only task reviews and extension requests', () => {
    ok(dashboardReviewQueueViewSchema, OK_DATA.review_queue);
    ok(dashboardReviewQueueViewSchema, { total: 1, items: [{ ...reviewItem, type: 'extension' }] });
    expect(paths(dashboardReviewQueueViewSchema, { total: 1, items: [journalItem] })).toEqual(['items']);
    expect(paths(dashboardReviewQueueViewSchema, { total: 0, items: [reviewItem] })).toEqual(['items']);
    bad(dashboardReviewQueueViewSchema, { total: 9, items: Array.from({ length: 6 }, () => reviewItem) });
  });
  it('approvals: the total is the sum by type, at most five items, routedUp counted', () => {
    ok(dashboardApprovalsViewSchema, OK_DATA.approvals);
    ok(dashboardApprovalsViewSchema, { total: 0, byType: {}, items: [], routedUp: 2 });
    expect(paths(dashboardApprovalsViewSchema, { ...(OK_DATA.approvals as object), total: 4 })).toEqual(['total']);
    expect(paths(dashboardApprovalsViewSchema, { total: 1, byType: { leave: 1 }, items: [journalItem, reviewItem], routedUp: 0 })).toEqual(['items']);
    bad(dashboardApprovalsViewSchema, { total: 6, byType: { leave: 6 }, items: Array.from({ length: 6 }, () => journalItem), routedUp: 0 });
    bad(dashboardApprovalsViewSchema, { total: 1, byType: { hire: 1 }, items: [], routedUp: 0 });
    bad(dashboardApprovalsViewSchema, { ...(OK_DATA.approvals as object), routedUp: -1 });
  });
  it('oversight: the Owner\'s read-only list, at most ten items, each says who must decide', () => {
    ok(dashboardOversightViewSchema, OK_DATA.oversight);
    ok(dashboardOversightViewSchema, { total: 0, byType: {}, items: [] });
    expect(paths(dashboardOversightViewSchema, { total: 1, byType: { leave: 1 }, items: [journalItem] })).toEqual(['items']);
    expect(paths(dashboardOversightViewSchema, { ...(OK_DATA.oversight as object), total: 5 })).toEqual(['total']);
    const ten = Array.from({ length: HOME_ITEM_LIMITS.oversight }, () => ({ ...journalItem, waitingFor: 'ACV-0003' }));
    ok(dashboardOversightViewSchema, { total: 10, byType: { journal_entry: 10 }, items: ten });
    bad(dashboardOversightViewSchema, { total: 11, byType: { journal_entry: 11 }, items: [...ten, ten[0]] });
  });
  it('security_alerts: open alerts, five items, the chain state or null', () => {
    ok(dashboardSecurityAlertsViewSchema, OK_DATA.security_alerts);
    ok(dashboardSecurityAlertsViewSchema, { open: 0, items: [], chain: null });
    ok(dashboardSecurityAlertsViewSchema, { open: 0, items: [], chain: { status: 'never_checked', checkedAt: null } });
    ok(dashboardSecurityAlertsViewSchema, { open: 0, items: [], chain: { status: 'broken', checkedAt: NOW } });
    expect(paths(dashboardSecurityAlertsViewSchema, { open: 0, items: [alertItem], chain: null })).toEqual(['items']);
    bad(dashboardSecurityAlertsViewSchema, { open: 9, items: Array.from({ length: 6 }, () => alertItem), chain: null });
    bad(dashboardSecurityAlertsViewSchema, { open: 0, items: [], chain: { status: 'fine', checkedAt: null } });
    bad(dashboardSecurityAlertsViewSchema, { open: 0, items: [], chain: { status: 'ok', checkedAt: NOW, headHash: 'a'.repeat(64) } });
  });
  it('online_now: at most eight sessions', () => {
    ok(dashboardOnlineNowViewSchema, OK_DATA.online_now);
    ok(dashboardOnlineNowViewSchema, { total: 0, sessions: [] });
    expect(paths(dashboardOnlineNowViewSchema, { total: 0, sessions: [sessionItem] })).toEqual(['sessions']);
    bad(dashboardOnlineNowViewSchema, { total: 20, sessions: Array.from({ length: HOME_ITEM_LIMITS.online_now + 1 }, () => sessionItem) });
  });
  it('payroll_stage: the newest run or null', () => {
    ok(dashboardPayrollStageViewSchema, { run: payrollRun });
    ok(dashboardPayrollStageViewSchema, { run: null });
    bad(dashboardPayrollStageViewSchema, {});
    bad(dashboardPayrollStageViewSchema, { run: payrollRun, runs: [] });
  });
});

// ---------------------------------------------------------------------------------------------------------------- widgets

describe('widget view', () => {
  it('accepts the data of every key, in the ok state', () => {
    for (const key of HOME_WIDGET_KEYS) ok(homeWidgetViewSchema, okWidget(key));
  });
  it('refuses the data of another key (the shape is told by the key)', () => {
    bad(homeWidgetViewSchema, { key: 'my_tasks', state: 'ok', data: OK_DATA.check_in });
    bad(homeWidgetViewSchema, { key: 'check_in', state: 'ok', data: OK_DATA.my_tasks });
    bad(homeWidgetViewSchema, { key: 'approvals', state: 'ok', data: OK_DATA.oversight });
    bad(homeWidgetViewSchema, { key: 'team_workload', state: 'ok', data: [workRow] });
    bad(homeWidgetViewSchema, { key: 'payroll_stage', state: 'ok', data: payrollRun });
  });
  it('wants data in the ok state, and refuses a widget that is ok but has none', () => {
    bad(homeWidgetViewSchema, { key: 'my_tasks', state: 'ok' });
    bad(homeWidgetViewSchema, { key: 'backup', state: 'ok', data: null });
    bad(homeWidgetViewSchema, { key: 'backup', state: 'ok', data: {} });
  });
  it('leaves the data of a module that is not built an open object (that module will define it)', () => {
    for (const key of Object.keys(HOME_PLACEHOLDER_MODULES)) {
      ok(homeWidgetViewSchema, { key, state: 'ok', data: { anything: [1, 2], nested: { a: 1 } } });
      bad(homeWidgetViewSchema, { key, state: 'ok', data: [1] });
      bad(homeWidgetViewSchema, { key, state: 'ok', data: 'x' });
    }
  });
  it('an empty widget has no data and no module', () => {
    ok(homeWidgetViewSchema, { key: 'my_tasks', state: 'empty' });
    ok(homeNoDataWidgetSchema, { key: 'approvals', state: 'empty', message: 'Nothing is waiting' });
    expect(paths(homeNoDataWidgetSchema, { key: 'approvals', state: 'empty', module: 'Module 5' })).toEqual(['module']);
    bad(homeWidgetViewSchema, { key: 'my_tasks', state: 'empty', data: OK_DATA.my_tasks });
  });
  it('an unavailable widget names its module and says why', () => {
    ok(homeWidgetViewSchema, { key: 'billing', state: 'unavailable', module: 'Module 13', message: 'Available when Module 13 is switched on' });
    expect(paths(homeNoDataWidgetSchema, { key: 'billing', state: 'unavailable', message: 'x' })).toEqual(['module']);
    expect(paths(homeNoDataWidgetSchema, { key: 'billing', state: 'unavailable', module: 'Module 13' })).toEqual(['message']);
    expect(paths(homeNoDataWidgetSchema, { key: 'billing', state: 'unavailable' })).toEqual(['module', 'message']);
  });
  it('a failed widget says so, with a short message and no data', () => {
    ok(homeWidgetViewSchema, { key: 'approvals', state: 'error', message: 'This part could not be loaded' });
    expect(paths(homeNoDataWidgetSchema, { key: 'approvals', state: 'error' })).toEqual(['message']);
    ok(homeNoDataWidgetSchema, { key: 'approvals', state: 'error', message: 'x'.repeat(HOME_MESSAGE_MAX) });
    bad(homeNoDataWidgetSchema, { key: 'approvals', state: 'error', message: 'x'.repeat(HOME_MESSAGE_MAX + 1) });
    bad(homeNoDataWidgetSchema, { key: 'approvals', state: 'error', message: '' });
    bad(homeWidgetViewSchema, { key: 'approvals', state: 'error', message: 'boom', data: {} });
    bad(homeWidgetViewSchema, { key: 'approvals', state: 'error', message: 'boom', stack: 'at x' });
  });
  it('refuses an unknown state and an unknown key', () => {
    expect([...HOME_WIDGET_STATES]).toEqual(['ok', 'empty', 'unavailable', 'error']);
    bad(homeWidgetViewSchema, { key: 'my_tasks', state: 'forbidden' });
    bad(homeWidgetViewSchema, { key: 'weather', state: 'empty' });
    bad(homeWidgetViewSchema, { state: 'empty' });
  });
});

// ------------------------------------------------------------------------------------------------------------- the answer

describe('GET /dashboard/home answer', () => {
  it('accepts the full layout of every variant (ok data, placeholders unavailable)', () => {
    for (const v of HOME_VARIANTS) ok(homeDashboardViewSchema, responseFor(v));
  });
  it('accepts a layout with the widgets the viewer may not see left out, and one with no widgets', () => {
    ok(homeDashboardViewSchema, responseFor('cto', ['check_in', 'team_kpis', 'review_queue', 'backup']));
    ok(homeDashboardViewSchema, responseFor('director', ['approvals', 'payroll_stage']));
    ok(homeDashboardViewSchema, responseFor('employee', []));
  });
  it('accepts a failed widget beside healthy ones', () => {
    const r = responseFor('cto');
    r.widgets[5] = { key: 'approvals', state: 'error', message: 'This part could not be loaded' } as never;
    ok(homeDashboardViewSchema, r);
  });
  it('refuses a widget that is not in the viewer\'s layout (a Developer never gets finance, team or security widgets)', () => {
    expect(paths(homeDashboardViewSchema, responseFor('employee', ['check_in', 'payroll_stage']))).toEqual(['widgets.1.key']);
    for (const key of ['payroll_stage', 'team_kpis', 'team_overdue', 'security_alerts', 'online_now', 'backup', 'oversight', 'approvals']) bad(homeDashboardViewSchema, { variant: 'employee', generatedAt: NOW, widgets: [widgetFor(key as HomeWidgetKey)] });
    bad(homeDashboardViewSchema, { variant: 'cto', generatedAt: NOW, widgets: [okWidget('oversight')] });
    bad(homeDashboardViewSchema, { variant: 'executive', generatedAt: NOW, widgets: [okWidget('approvals')] });
  });
  it('refuses widgets out of the layout\'s order, and a widget twice', () => {
    expect(paths(homeDashboardViewSchema, responseFor('employee', ['my_tasks', 'check_in']))).toEqual(['widgets.1.key']);
    expect(paths(homeDashboardViewSchema, responseFor('employee', ['check_in', 'check_in']))).toContain('widgets.1.key');
  });
  it('refuses a bad variant, time or extra field, and more than 20 widgets', () => {
    for (const patch of [{ variant: 'owner' }, { variant: '' }, { generatedAt: 'now' }, { generatedAt: '2026-11-20' }, { viewer: 'ACV-0003' }]) bad(homeDashboardViewSchema, { ...responseFor('employee'), ...patch });
    bad(homeDashboardViewSchema, { variant: 'cto', generatedAt: NOW, widgets: Array.from({ length: 21 }, () => ({ key: 'check_in', state: 'empty' })) });
    bad(homeDashboardViewSchema, { variant: 'cto', generatedAt: NOW });
  });
  it('a failing finance widget has nowhere to hide: the finance keys are refused in every state', () => {
    for (const state of ['ok', 'empty', 'error', 'unavailable']) bad(homeDashboardViewSchema, { variant: 'finance', generatedAt: NOW, widgets: [{ key: 'finance_kpis', state, message: 'x', module: 'Module 11', data: {} }] });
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
  const own = exportedNames(readFileSync(join(dir, 'dashboard.ts'), 'utf8'));

  it('reads this file and the others', () => {
    expect(files).toEqual(expect.arrayContaining(['dashboard.ts', 'approvals.ts', 'tasks.ts', 'payroll.ts', 'shared.ts']));
    expect(own.length).toBeGreaterThan(60);
    expect(own).toContain('HomeDashboardView'); // a type: found only because the source is read
    expect(own).toContain('homeDashboardViewSchema');
    expect(own).toContain('DashboardTaskItemView');
  });
  it('dashboard.ts exports no name that another contracts file exports', () => {
    const clashes: string[] = [];
    for (const file of files.filter((f) => f !== 'dashboard.ts')) {
      const others = new Set(exportedNames(readFileSync(join(dir, file), 'utf8')));
      for (const name of own) if (others.has(name)) clashes.push(`${name} (also in ${file})`);
    }
    expect(clashes).toEqual([]);
  });
  it('every name starts with Home or Dashboard (any case style)', () => {
    expect(own.filter((n) => !/^(?:Home|home|HOME_|Dashboard|dashboard|DASHBOARD_)/.test(n))).toEqual([]);
  });
  it('reaches the website and the server through index.ts: every run-time name is the same object there', () => {
    const all = everything as Record<string, unknown>;
    const values = Object.keys(dashboard);
    expect(values.length).toBeGreaterThan(40);
    for (const name of values) expect(all[name], name).toBe((dashboard as Record<string, unknown>)[name]);
  });
  it('index.ts has the one export line for dashboard', () => {
    const index = readFileSync(join(dir, 'index.ts'), 'utf8');
    expect(index.match(/export \* from '\.\/dashboard';/g)).toHaveLength(1);
  });
  it('no contracts file exports the five new files\' names twice (all five new files together)', () => {
    // notifications.ts is Module 14's file (with Module 12's additions): its names share no one prefix, so only the
    // "no name twice" rule applies to it.
    const prefixes: Record<string, RegExp | null> = {
      'audit.ts': /^(?:Audit|audit|AUDIT_)/,
      'notifications.ts': null,
      'backup.ts': /^(?:Backup|backup|BACKUP_)/,
      'system-settings.ts': /^(?:Settings|settings|SETTINGS_)/,
      'dashboard.ts': /^(?:Home|home|HOME_|Dashboard|dashboard|DASHBOARD_)/,
    };
    const owner = new Map<string, string>();
    for (const [file, prefix] of Object.entries(prefixes)) {
      for (const name of exportedNames(readFileSync(join(dir, file), 'utf8'))) {
        if (prefix) expect(prefix.test(name), `${file} ${name}`).toBe(true);
        expect(owner.get(name), `${name} in ${file} and ${owner.get(name)}`).toBeUndefined();
        owner.set(name, file);
      }
    }
    expect(owner.size).toBeGreaterThan(250);
  });
});
