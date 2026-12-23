import { describe, expect, it } from 'vitest';
import {
  HOME_FINANCE_WIDGET_KEYS,
  HOME_WIDGET_KEYS,
  dashboardApprovalItemViewSchema,
  type ApprovalItemView,
  type LeaveBalancesResponse,
  type OnlineSessionView,
  type SecurityAlertView,
  type TaskView,
  type TeamTodayResponse,
  type TodayResponse,
} from '@aceva/contracts';
import {
  WIDGET_DATA_SCHEMAS,
  approvalItem,
  approvalsData,
  backupSummaryData,
  chainData,
  checkInData,
  leaveBalanceData,
  myTasksData,
  onlineNowData,
  oversightData,
  payrollStageData,
  reviewQueueData,
  scorecardData,
  securityAlertsData,
  taskItem,
  teamKpisData,
  teamOverdueData,
  teamTodayData,
  teamWorkloadData,
} from './widget-data';

const UUID_A = '3f2b8c0e-1111-4222-8333-444455556666';
const UUID_B = '3f2b8c0e-1111-4222-8333-444455557777';

const task = (over: Partial<TaskView> = {}): TaskView =>
  ({
    id: UUID_A,
    number: 'T-0001',
    title: 'Write the report',
    description: 'A long private description that must not travel',
    assignee: 'ACV-0006',
    assignedBy: 'ACV-0004',
    priority: 'medium',
    size: 'M',
    points: 5,
    estimatedHours: 8,
    startDate: '2026-11-20T04:00:00.000Z',
    deadline: '2026-11-30T12:00:00.000Z',
    originalDeadline: '2026-11-30T12:00:00.000Z',
    status: 'in_progress',
    isOverdue: false,
    checklist: [],
    attachments: [],
    personal: false,
    extensionsCount: 0,
    createdAt: '2026-11-20T04:00:00.000Z',
    updatedAt: '2026-11-20T04:00:00.000Z',
    ...over,
  }) as TaskView;

const today = (over: Partial<TodayResponse> = {}): TodayResponse =>
  ({
    empId: 'ACV-0006',
    date: '2026-11-25',
    serverTime: '2026-11-25T04:00:00.000Z',
    workingDay: true,
    holiday: null,
    leave: null,
    schedule: { id: UUID_B, name: 'Office hours' },
    checkIn: null,
    checkOut: null,
    lateMinutes: 0,
    missedCheckout: false,
    status: 'future',
    canCheckIn: true,
    canCheckOut: false,
    checkInAllowedHere: true,
    sessions: [{ id: UUID_A, checkIn: '2026-11-25T03:00:00.000Z', checkOut: '2026-11-25T03:30:00.000Z', original: null, origin: 'live', closeReason: 'manual', open: false, unclosed: false, lastActivityAt: null, minutes: 30 }],
    openSession: false,
    hours: { workedMinutes: 30, regularMinutes: 30, additionalMinutes: 0, thresholdMinutes: 420 },
    liveWorkedMinutes: 30,
    autoCheckouts: 0,
    ...over,
  }) as unknown as TodayResponse;

const inbox = (over: Partial<ApprovalItemView> = {}): ApprovalItemView => ({
  id: 'leave:abc',
  type: 'leave',
  refId: 'abc',
  refNumber: 'LV-2026-0001',
  title: 'Casual leave · 2 days',
  subtitle: '4 May 2027 · “Family”',
  requester: 'ACV-0006',
  from: '2027-05-04',
  to: '2027-05-05',
  createdAt: '2026-11-20T04:00:00.000Z',
  href: '/leave?tab=approvals',
  needsStepUp: true,
  approveLabel: 'Approve',
  ...over,
});

describe('every widget with data has a strict schema, and the finance cards have none', () => {
  it('covers the widgets of the built modules and none of the finance widgets', () => {
    expect(Object.keys(WIDGET_DATA_SCHEMAS).sort()).toEqual(
      [
        'check_in', 'my_tasks', 'leave_balance', 'my_scorecard', 'team_kpis', 'team_today', 'team_workload', 'team_overdue', 'review_queue', 'approvals',
        'oversight', 'security_alerts', 'online_now', 'payroll_stage', 'backup',
      ].sort(),
    );
    for (const key of HOME_FINANCE_WIDGET_KEYS) {
      expect(Object.keys(WIDGET_DATA_SCHEMAS)).not.toContain(key);
      expect(HOME_WIDGET_KEYS as readonly string[]).not.toContain(key);
    }
  });

  it('refuses a field that is not in the contract (strict)', () => {
    const data = { ...checkInData(today()), secret: 'x' };
    expect(WIDGET_DATA_SCHEMAS.check_in!.safeParse(data).success).toBe(false);
  });
});

describe('own widgets', () => {
  it('check_in copies the day and leaves the schedule and the Emp-ID behind', () => {
    const data = checkInData(today());
    expect(Object.keys(data)).not.toContain('schedule');
    expect(Object.keys(data)).not.toContain('empId');
    // The sessions travel as counts and minutes only: no session list, no session ids or times.
    expect(Object.keys(data)).not.toContain('sessions');
    expect(Object.keys(data)).not.toContain('hours');
    expect(data).toMatchObject({ openSession: false, sessionCount: 1, workedMinutes: 30, regularMinutes: 30, additionalMinutes: 0, liveWorkedMinutes: 30, autoCheckouts: 0 });
    expect(JSON.stringify(data)).not.toContain(UUID_A);
    expect(WIDGET_DATA_SCHEMAS.check_in!.safeParse(data).success).toBe(true);
  });

  it('my_tasks counts and shows five; a task carries no description', () => {
    const tasks = Array.from({ length: 8 }, (_, i) => task({ id: `3f2b8c0e-1111-4222-8333-44445555000${i}`, number: `T-000${i}`, isOverdue: i < 2 }));
    const data = myTasksData(tasks);
    expect(data).toMatchObject({ open: 8, overdue: 2 });
    expect(data.items).toHaveLength(5);
    expect(JSON.stringify(data)).not.toContain('private description');
    expect(Object.keys(taskItem(tasks[0])).sort()).toEqual(['assignee', 'deadline', 'id', 'isOverdue', 'number', 'priority', 'size', 'status', 'title']);
    expect(WIDGET_DATA_SCHEMAS.my_tasks!.safeParse(data).success).toBe(true);
    expect(WIDGET_DATA_SCHEMAS.my_tasks!.safeParse(myTasksData([])).success).toBe(true);
  });

  it('leave_balance drops the "overridden" flag and keeps the numbers', () => {
    const b = {
      empId: 'ACV-0006',
      year: 2026,
      balances: [{ leaveTypeId: UUID_A, key: 'casual', name: 'Casual', paid: true, color: '#fff', total: 10, overridden: true, used: 2, pending: 1, remaining: 7 }],
    } as unknown as LeaveBalancesResponse;
    const data = leaveBalanceData(b);
    expect(JSON.stringify(data)).not.toContain('overridden');
    expect(JSON.stringify(data)).not.toContain('ACV-0006');
    expect(WIDGET_DATA_SCHEMAS.leave_balance!.safeParse(data).success).toBe(true);
  });

  it('my_scorecard is the live month and the latest card only, both may be null', () => {
    const data = scorecardData({ month: '2026-11', score: 81.5, band: 'good', taskCount: 4, smallSample: false }, { id: UUID_A, month: '2026-10', score: 77, band: 'good', status: 'released' });
    expect(WIDGET_DATA_SCHEMAS.my_scorecard!.safeParse(data).success).toBe(true);
    expect(WIDGET_DATA_SCHEMAS.my_scorecard!.safeParse(scorecardData(null, null)).success).toBe(true);
  });
});

describe('team widgets', () => {
  const teamToday: TeamTodayResponse = {
    date: '2026-11-25',
    workingDay: true,
    rows: [
      { empId: 'ACV-0006', name: 'Fahad Khan', state: 'in', checkIn: '2026-11-25T04:00:00.000Z', checkOut: null, firstLogin: null, lateMinutes: 0, leaveTypeName: null, workedMinutes: 0 },
      { empId: 'ACV-0007', name: 'Mariam Shah', state: 'late', checkIn: '2026-11-25T04:40:00.000Z', checkOut: null, firstLogin: null, lateMinutes: 40, leaveTypeName: null, workedMinutes: 0 },
      { empId: 'ACV-0008', name: 'Ali Raza', state: 'checked_out', checkIn: '2026-11-25T04:40:00.000Z', checkOut: '2026-11-25T12:00:00.000Z', firstLogin: null, lateMinutes: 10, leaveTypeName: null, workedMinutes: 440 },
      { empId: 'ACV-0011', name: 'Danish Iqbal', state: 'leave', checkIn: null, checkOut: null, firstLogin: null, lateMinutes: 0, leaveTypeName: 'Casual', workedMinutes: 0 },
      { empId: 'ACV-0013', name: 'Nida Aslam', state: 'not_in', checkIn: null, checkOut: null, firstLogin: null, lateMinutes: 0, leaveTypeName: null, workedMinutes: 0 },
    ],
  };

  it('team_kpis counts people who are in, late (among those in) and on leave, and the open and overdue tasks', () => {
    const data = teamKpisData('team', 5, teamToday, [task({ isOverdue: true }), task(), task()]);
    expect(data).toEqual({ scope: 'team', people: 5, presentToday: 3, lateToday: 2, onLeaveToday: 1, openTasks: 3, overdueTasks: 1 });
    expect(WIDGET_DATA_SCHEMAS.team_kpis!.safeParse(data).success).toBe(true);
  });

  it('team_today and team_workload copy rows field by field', () => {
    const data = teamTodayData(teamToday);
    expect(data.rows).toHaveLength(5);
    expect(WIDGET_DATA_SCHEMAS.team_today!.safeParse(data).success).toBe(true);
    const work = teamWorkloadData([{ empId: 'ACV-0006', openHours: 12.5, capacity: 40, openTasks: 3 }]);
    expect(WIDGET_DATA_SCHEMAS.team_workload!.safeParse(work).success).toBe(true);
  });

  it('team_overdue lists only overdue tasks, the oldest deadline first, five of them', () => {
    const tasks = [
      task({ id: UUID_A, number: 'T-1', isOverdue: true, deadline: '2026-11-10T00:00:00.000Z' }),
      task({ id: UUID_B, number: 'T-2', isOverdue: false, deadline: '2026-11-01T00:00:00.000Z' }),
      ...Array.from({ length: 6 }, (_, i) => task({ id: `3f2b8c0e-1111-4222-8333-44445555999${i}`, number: `T-${i + 3}`, isOverdue: true, deadline: `2026-11-1${i + 1}T00:00:00.000Z` })),
    ];
    const data = teamOverdueData(tasks);
    expect(data.total).toBe(7);
    expect(data.items).toHaveLength(5);
    expect(data.items[0].number).toBe('T-1');
    expect(data.items.every((t) => t.isOverdue)).toBe(true);
    expect(WIDGET_DATA_SCHEMAS.team_overdue!.safeParse(data).success).toBe(true);
  });
});

describe('approval widgets', () => {
  it('maps an inbox item field by field (no step-up flag, no labels, no dates) and fits the contract', () => {
    const item = approvalItem(inbox(), false);
    expect(item).not.toBeNull();
    expect(Object.keys(item!).sort()).toEqual(['createdAt', 'href', 'id', 'refId', 'refNumber', 'requester', 'subtitle', 'title', 'type']);
    expect(dashboardApprovalItemViewSchema.safeParse(item).success).toBe(true);
  });

  it('leaves out an item that does not fit the contract instead of sending it half wrong', () => {
    expect(approvalItem(inbox({ requester: 'not-an-emp-id' }), false)).toBeNull();
    expect(approvalItem(inbox({ href: 'https://evil.example/x' }), false)).toBeNull();
    expect(approvalItem(inbox({ href: '//evil.example' }), false)).toBeNull();
  });

  it('cuts a long title and subtitle to the contract limits', () => {
    const item = approvalItem(inbox({ title: 'T'.repeat(500), subtitle: 'S'.repeat(500) }), false)!;
    expect(item.title).toHaveLength(300);
    expect(item.subtitle).toHaveLength(300);
  });

  it('puts no amount on the home page: the subtitle of a Won request and of a commission line is left out, every other one stays', () => {
    // The subtitles exactly as Module 15 writes them (sales-approvals.provider.ts).
    const won = inbox({ id: 'won_deal:d1', type: 'won_deal', refId: 'd1', refNumber: 'DL-2026-0007', title: 'Won: Northwind Ltd', subtitle: 'Web development · USD 2500.00 · owner Sara Malik', href: '/sales/deals/d1' });
    const commission = inbox({ id: 'commission:c1', type: 'commission', refId: 'c1', refNumber: 'DL-2026-0007', title: 'Commission: Northwind Ltd', subtitle: 'Sara Malik · PKR 1,234.00 · the earner has left', href: '/sales/targets?tab=commission' });
    for (const source of [won, commission]) {
      const item = approvalItem(source, false);
      expect(item, source.type).not.toBeNull();
      expect(item, source.type).not.toHaveProperty('subtitle');
      expect(item).toMatchObject({ id: source.id, type: source.type, title: source.title, href: source.href });
    }
    const lists = [approvalsData([won, commission, inbox()], 0), oversightData([{ ...won, waitingFor: 'ACV-0002' }, { ...commission, waitingFor: 'ACV-0002' }])];
    for (const data of lists) {
      expect(JSON.stringify(data)).not.toMatch(/PKR|USD|2500|1,234/);
    }
    expect(lists[0]!.items.find((i) => i.type === 'leave')?.subtitle).toBe('4 May 2027 · “Family”');
    expect(WIDGET_DATA_SCHEMAS.approvals!.safeParse(lists[0]).success).toBe(true);
    expect(WIDGET_DATA_SCHEMAS.oversight!.safeParse(lists[1]).success).toBe(true);
  });

  it('approvals: oldest first, five shown, the total and the counts by type are all of them', () => {
    const items = [
      ...Array.from({ length: 4 }, (_, i) => inbox({ id: `leave:${i}`, refId: `${i}`, createdAt: `2026-11-0${i + 2}T00:00:00.000Z` })),
      ...Array.from({ length: 3 }, (_, i) => inbox({ id: `payroll:${i}`, type: 'payroll', refId: `p${i}`, createdAt: `2026-11-0${i + 1}T00:00:00.000Z`, href: '/payroll' })),
    ];
    const data = approvalsData(items, 2);
    expect(data.total).toBe(7);
    expect(data.byType).toEqual({ payroll: 3, leave: 4 });
    expect(data.items).toHaveLength(5);
    expect(data.items[0].createdAt).toBe('2026-11-01T00:00:00.000Z');
    expect(data.routedUp).toBe(2);
    expect(WIDGET_DATA_SCHEMAS.approvals!.safeParse(data).success).toBe(true);
    expect(JSON.stringify(data)).not.toContain('needsStepUp');
  });

  it('review_queue shows task reviews and extension requests only', () => {
    const data = reviewQueueData([inbox({ id: 'task_review:1', type: 'task_review', refId: '1', href: '/tasks/1' }), inbox({ id: 'extension:2', type: 'extension', refId: '2', href: '/tasks/2' }), inbox()]);
    expect(data.total).toBe(2);
    expect(data.items.map((i) => i.type)).toEqual(['task_review', 'extension']);
    expect(WIDGET_DATA_SCHEMAS.review_queue!.safeParse(data).success).toBe(true);
  });

  it('oversight: every item says who must decide, ten shown; an item without that is left out', () => {
    const items = [
      ...Array.from({ length: 12 }, (_, i) => inbox({ id: `leave:${i}`, refId: `${i}`, waitingFor: 'ACV-0003', createdAt: `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00.000Z` })),
      inbox({ id: 'leave:none', refId: 'none' }),
    ];
    const data = oversightData(items);
    expect(data.total).toBe(12);
    expect(data.items).toHaveLength(10);
    expect(data.items.every((i) => i.waitingFor === 'ACV-0003')).toBe(true);
    expect(WIDGET_DATA_SCHEMAS.oversight!.safeParse(data).success).toBe(true);
  });
});

describe('security, system and payroll widgets', () => {
  const alert = (i: number): SecurityAlertView => ({ id: `3f2b8c0e-1111-4222-8333-44445555${String(i).padStart(4, '0')}`, rule: 'After hours', severity: 'high', empId: 'ACV-0006', at: `2026-11-2${i}T00:00:00.000Z`, details: 'detail', status: 'open', note: 'secret note' });

  it('security_alerts: open count, the newest five, the chain state, and no note or kind', () => {
    const data = securityAlertsData([1, 2, 3, 4, 5, 6, 7].map(alert), chainData({ ok: true, checkedAt: new Date('2026-11-25T01:45:00.000Z') }));
    expect(data.open).toBe(7);
    expect(data.items).toHaveLength(5);
    expect(data.items[0].at).toBe('2026-11-27T00:00:00.000Z');
    expect(data.chain).toEqual({ status: 'ok', checkedAt: '2026-11-25T01:45:00.000Z' });
    expect(JSON.stringify(data)).not.toContain('secret note');
    expect(WIDGET_DATA_SCHEMAS.security_alerts!.safeParse(data).success).toBe(true);
  });

  it('chainData: broken, and none when no check ever ran', () => {
    expect(chainData({ ok: false, checkedAt: new Date('2026-11-25T01:45:00.000Z') })).toEqual({ status: 'broken', checkedAt: '2026-11-25T01:45:00.000Z' });
    expect(chainData(null)).toBeNull();
    expect(WIDGET_DATA_SCHEMAS.security_alerts!.safeParse(securityAlertsData([], null)).success).toBe(true);
  });

  it('online_now: the first eight and the total; no device or city', () => {
    const sessions = Array.from({ length: 11 }, (_, i): OnlineSessionView => ({ sessionId: `3f2b8c0e-1111-4222-8333-44445555${String(i).padStart(4, '0')}`, empId: 'ACV-0006', since: '2026-11-25T03:00:00.000Z', currentScreen: '/tasks', state: 'active', device: 'Windows PC', city: 'Karachi' }));
    const data = onlineNowData(sessions);
    expect(data.total).toBe(11);
    expect(data.sessions).toHaveLength(8);
    expect(JSON.stringify(data)).not.toContain('Karachi');
    expect(WIDGET_DATA_SCHEMAS.online_now!.safeParse(data).success).toBe(true);
  });

  it('payroll_stage carries the stage and no amount, no person, no total', () => {
    const run = {
      id: UUID_A,
      number: 'PR-2026-11',
      month: '2026-11',
      stage: 'prepared',
      paid: false,
      headcount: 11,
      totals: { net: '9999999.00' },
      preparedBy: { empId: 'ACV-0010', name: 'Sana Malik' },
      missingPay: [{ empId: 'ACV-0014', name: 'Saad Mirza' }],
      next: { action: 'approve', label: 'The Director approves it (confirming their password again)' },
    };
    const data = payrollStageData(run);
    const text = JSON.stringify(data);
    expect(text).not.toContain('9999999');
    expect(text).not.toContain('totals');
    expect(text).not.toContain('Sana');
    expect(text).not.toContain('ACV-');
    expect(WIDGET_DATA_SCHEMAS.payroll_stage!.safeParse(data).success).toBe(true);
    expect(WIDGET_DATA_SCHEMAS.payroll_stage!.safeParse(payrollStageData(null)).success).toBe(true);
  });

  it('the payroll schema refuses a run that carries a total', () => {
    const withTotals = { run: { ...payrollStageData({ id: UUID_A, number: 'PR-2026-11', month: '2026-11', stage: 'prepared', paid: false, headcount: 1, next: { action: null, label: 'x' } }).run, totals: { currency: 'PKR', net: '1.00' } } };
    expect(WIDGET_DATA_SCHEMAS.payroll_stage!.safeParse(withTotals).success).toBe(false);
  });

  it('backup: the compact summary only', () => {
    const data = backupSummaryData({
      configured: true,
      offsite: false,
      lastBackupAt: '2026-11-25T21:00:00.000Z',
      ok: true,
      nextBackupAt: '2026-11-26T21:00:00.000Z',
      dailyCopies: 30,
      monthlyCopies: 3,
      running: false,
      lastRestoreTest: { at: '2026-11-01T00:00:00.000Z', ok: true },
      ...({ location: '/secret/path', recent: [] } as object),
    } as Parameters<typeof backupSummaryData>[0]);
    expect(JSON.stringify(data)).not.toContain('/secret/path');
    expect(WIDGET_DATA_SCHEMAS.backup!.safeParse(data).success).toBe(true);
  });
});
