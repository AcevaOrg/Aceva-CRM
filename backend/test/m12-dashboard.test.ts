import { createHash } from 'node:crypto';
import {
  HOME_LAYOUTS,
  HOME_PLACEHOLDER_MODULES,
  homeDashboardViewSchema,
  homeWidgetViewSchema,
  type ApprovalItemView,
  type HomeDashboardView,
  type HomeVariant,
  type HomeWidgetView,
} from '@aceva/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SESSION_ACTIVITY } from '../src/access/decorators';
import { NOT_RECORDED } from '../src/activity/activity.decorators';
import { ActivityRecorder } from '../src/activity/activity-recorder.service';
import { DashboardController } from '../src/dashboard/dashboard.controller';
import { HomeWidgetRegistry, type HomeWidgetProvider } from '../src/dashboard/home-widget';
import { HOME_LAYOUTS as PURE_LAYOUTS } from '../src/dashboard/rules/dashboard-layouts';
import { HOME_WIDGET_ERROR_MESSAGE } from '../src/dashboard/rules/widget-timeout';
import { placeholder, widget } from '../src/dashboard/widgets/widget-support';
import { LedgerPostingPort } from '../src/finance/ledger-posting.port';
import { dec } from '../src/common/money';
import type { PrismaClient } from '../src/generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, type SignedIn, type TestApp } from './helpers/app';
import { accountId, CODES, postPayrollEntry } from './helpers/finance-fixtures';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';
import { setPay, TEST_SLABS } from './m8-support';

/**
 * Module 12 part D: GET /dashboard/home and the read-only approval sources.
 *
 * The books of this file (Monday 3 May 2027, 07:00 Pakistan time): a developer and the Director each ask for leave, a developer asks for
 * an attendance correction, Finance sends a journal entry for approval and the Director has one of his own (which waits for the Owner),
 * Finance prepares the April payroll and runs the September 2026 month close, the CTO has a task waiting for review, an extension
 * request and an overdue task, one security alert is open and the last audit chain check failed. Every amount is a distinctive number, so
 * the privacy scan would see it if any of them ever reached a home page.
 */
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';
const DEV3 = 'ACV-0008';
const SALES = 'ACV-0009';
const FINANCE = 'ACV-0010';
const SQA1 = 'ACV-0011';
const API = '/api/v1';
const MINUTE = 60_000;
const DAY = 86_400_000;

/** The distinctive amounts of this file: none of them may appear on any home page. */
const DEV1_SALARY = '987654.32';
const DEV2_SALARY = '86420.17';
const FINANCE_ENTRY = '43210.55';
const DIRECTOR_ENTRY = '43999.99';
const DEV1_ACCOUNT = 'PK11HABB0000000000007777';

/** One person for each layout. */
const PERSONAS: Array<{ who: string; variant: HomeVariant }> = [
  { who: OWNER, variant: 'executive' },
  { who: DIRECTOR, variant: 'director' },
  { who: CTO, variant: 'cto' },
  { who: FINANCE, variant: 'finance' },
  { who: SALES, variant: 'sales' },
  { who: DEV1, variant: 'employee' },
];

const SOURCE_TYPES = ['leave', 'attendance_correction', 'journal_entry', 'payroll', 'month_close'] as const;

let t: TestApp;
let prisma: PrismaClient;
let registry: HomeWidgetRegistry;
let recorder: ActivityRecorder;
const empUuid = new Map<string, string>();
let chainBeforeAnyCheck: unknown = 'not read';
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const made = {
  devLeave: '',
  directorLeave: '',
  correction: '',
  financeEntry: '',
  directorEntry: '',
  payrollRun: '',
  reviewTask: '',
  extensionTask: '',
  overdueTask: '',
  payrollNet: '',
};

const homeOf = async (who: string): Promise<HomeDashboardView> => (await t.as(who).get(`${API}/dashboard/home`).expect(200)).body as HomeDashboardView;
const widgetOf = (home: HomeDashboardView, key: string): HomeWidgetView => {
  const found = home.widgets.find((w) => w.key === key);
  if (!found) throw new Error(`${key} is not in the ${home.variant} home: ${home.widgets.map((w) => w.key).join(', ')}`);
  return found;
};
/** The data of a widget that must be `ok`. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const dataOf = (home: HomeDashboardView, key: string): any => {
  const w = widgetOf(home, key);
  if (w.state !== 'ok') throw new Error(`${key} of the ${home.variant} home is ${w.state}: ${JSON.stringify(w)}`);
  return w.data;
};
const keysOf = (home: HomeDashboardView) => home.widgets.map((w) => w.key);
const approvalsOf = async (who: string) => (await t.as(who).get(`${API}/approvals`).expect(200)).body as { items: ApprovalItemView[]; routedUp: number };
const oversightOf = async (who: string) => (await t.as(who).get(`${API}/approvals/oversight`).expect(200)).body as ApprovalItemView[];
const fromSources = (items: ApprovalItemView[]) => items.filter((i) => (SOURCE_TYPES as readonly string[]).includes(i.type));
const ids = (items: ApprovalItemView[]) => items.map((i) => i.id).sort();

/** Runs `work` with some permissions added to or taken from a role, and puts the role back whatever happens. */
async function withRolePermissions(roleKey: string, change: { add?: string[]; remove?: string[] }, work: () => Promise<void>): Promise<void> {
  const role = await prisma.role.findUniqueOrThrow({ where: { key: roleKey }, select: { id: true } });
  const perms = await prisma.permission.findMany({ where: { key: { in: [...(change.add ?? []), ...(change.remove ?? [])] } }, select: { id: true, key: true } });
  const idOf = (key: string) => {
    const p = perms.find((x) => x.key === key);
    if (!p) throw new Error(`Unknown permission ${key}`);
    return p.id;
  };
  const added: string[] = [];
  const removed: string[] = [];
  try {
    for (const key of change.add ?? []) {
      if (await prisma.rolePermission.count({ where: { roleId: role.id, permissionId: idOf(key) } })) continue;
      await prisma.rolePermission.create({ data: { roleId: role.id, permissionId: idOf(key) } });
      added.push(idOf(key));
    }
    for (const key of change.remove ?? []) {
      const res = await prisma.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: idOf(key) } });
      if (res.count !== 1) throw new Error(`The role ${roleKey} did not hold ${key}`);
      removed.push(idOf(key));
    }
    await work();
  } finally {
    if (added.length) await prisma.rolePermission.deleteMany({ where: { roleId: role.id, permissionId: { in: added } } });
    for (const permissionId of removed) await prisma.rolePermission.create({ data: { roleId: role.id, permissionId } });
  }
}

/** Every key of every object inside `value`. */
function allKeys(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => allKeys(v, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.add(k);
      allKeys(v, out);
    }
  }
  return out;
}

async function setUpTheBooks(): Promise<void> {
  const nowPlus = (ms: number) => new Date(t.clock.now().getTime() + ms).toISOString();

  // leave: DEV1 (waits for the Director) and the Director (waits for the Owner)
  const types = (await t.as(DEV1).get(`${API}/leave/types`).expect(200)).body as Array<{ id: string; key: string }>;
  const casual = types.find((x) => x.key === 'casual')!.id;
  made.devLeave = (await t.as(DEV1).post(`${API}/leave/requests`).send({ leaveTypeId: casual, from: '2027-05-10', to: '2027-05-11', reason: 'Family matters' }).expect(201)).body.id;
  made.directorLeave = (await t.as(DIRECTOR).post(`${API}/leave/requests`).send({ leaveTypeId: casual, from: '2027-05-12', to: '2027-05-12', reason: 'Personal day' }).expect(201)).body.id;

  // a correction of a developer (waits for the Director)
  made.correction = (await t.as(DEV2).post(`${API}/attendance/corrections`).send({ date: '2027-04-30', checkIn: '09:05', reason: 'The gate reader was down' }).expect(201)).body.id;

  // tasks of the CTO: one waiting for review, one with an extension request, one overdue
  const taskBody = (assignee: string, title: string) => ({ title, description: 'A task of the dashboard test', assignee, priority: 'medium', size: 'S', estimatedHours: 1, startDate: nowPlus(0), deadline: nowPlus(10 * DAY), checklist: [] });
  const newTask = async (assignee: string, title: string) => (await t.as(CTO).post(`${API}/tasks`).send(taskBody(assignee, title)).expect(201)).body as { id: string; number: string };
  const review = await newTask(DEV3, 'Task waiting for the CTO');
  await t.as(DEV3).post(`${API}/tasks/${review.id}/start`).send({}).expect(200);
  await t.as(DEV3).post(`${API}/tasks/${review.id}/submit`).send({}).expect(200);
  made.reviewTask = review.id;
  const extension = await newTask(DEV2, 'Task that needs more time');
  await t.as(DEV2).post(`${API}/tasks/${extension.id}/extensions`).send({ requestedDeadline: nowPlus(20 * DAY), reason: 'The supplier is late' }).expect(201);
  made.extensionTask = extension.id;
  const overdue = await newTask(DEV1, 'Task that is late');
  // the deadline is moved into the past (the first deadline stays: the database keeps it)
  await prisma.task.update({ where: { id: overdue.id }, data: { startDate: new Date('2027-04-20T04:00:00Z'), deadline: new Date('2027-04-29T12:00:00Z') } });
  made.overdueTask = overdue.id;

  // finance: Finance's entry waits for the Director; one made by the Director waits for the Owner
  const line = async (code: string, side: 'debit' | 'credit', amount: string) => ({ accountId: await accountId(t, code), [side]: amount });
  made.financeEntry = (
    await t
      .as(FINANCE)
      .post(`${API}/journal-entries`)
      .send({ date: '2027-05-03', description: 'Office chairs for the team', lines: [await line(CODES.officeExpense, 'debit', FINANCE_ENTRY), await line(CODES.bankPkr, 'credit', FINANCE_ENTRY)], submit: true })
      .expect(201)
  ).body.id;
  const director = empUuid.get(DIRECTOR)!;
  const service = t.app.get(PrismaService);
  made.directorEntry = (
    await service.$transaction((tx) =>
      t.app.get(LedgerPostingPort).createSystemEntry(tx, {
        source: 'advance',
        sourceRef: 'dashboard-director',
        purpose: 'payout',
        entryDate: '2027-05-03',
        description: 'An advance the Director recorded',
        makerId: director,
        lines: [
          { accountRole: 'salary_expense', debit: dec(DIRECTOR_ENTRY) },
          { accountRole: 'salary_payable', credit: dec(DIRECTOR_ENTRY) },
        ],
      }),
    )
  ).id;

  // the September 2026 close, run by Finance and waiting for the Director
  await postPayrollEntry(t, '2026-09', '1000.00');
  await t.as(FINANCE).post(`${API}/periods/2026-09/close`).expect(200);

  // the April payroll, prepared by Finance and waiting for the Director
  await setPay(t, prisma, DEV1, { base: DEV1_SALARY, account: DEV1_ACCOUNT });
  await setPay(t, prisma, DEV2, { base: DEV2_SALARY });
  await t.as(DIRECTOR).post(`${API}/settings/tax-slabs`).send(TEST_SLABS).expect(201);
  const run = (await t.as(FINANCE).post(`${API}/payroll/runs`).send({ month: '2027-04' }).expect(201)).body as { id: string };
  made.payrollRun = run.id;
  await t.as(FINANCE).post(`${API}/payroll/runs/${run.id}/calculate`).expect(200);
  const prepared = (await t.as(FINANCE).post(`${API}/payroll/runs/${run.id}/prepare`).expect(200)).body as { totals: { net: string } };
  made.payrollNet = prepared.totals.net;

  // an open security alert and two audit chain checks (the newest failed)
  await prisma.securityAlert.create({
    data: { kind: 'outside_hours', rule: 'Sign in outside working hours', severity: 'high', employeeId: empUuid.get(DEV1)!, occurredAt: t.clock.now(), details: 'Signed in at 02:10 from a new place', dedupeKey: 'dashboard-test-alert' },
  });
  // what the home page says while no audit chain check has ever run (checks are insert-only, so this is the only moment to look)
  chainBeforeAnyCheck = ((await homeOf(CTO)).widgets.find((w) => w.key === 'security_alerts') as { data?: { chain: unknown } }).data?.chain;
  const hash = 'a'.repeat(64);
  await prisma.auditIntegrityCheck.create({ data: { checkedAt: new Date('2027-05-02T01:45:00Z'), source: 'job', ok: true, rowsChecked: 10, headSeq: 10, headHash: hash } });
  await prisma.auditIntegrityCheck.create({ data: { checkedAt: new Date('2027-05-03T01:45:00Z'), source: 'manual', ok: false, rowsChecked: 12, headSeq: 12, headHash: hash, brokenAtSeq: 7, reason: 'hash_mismatch' } });
}

beforeAll(async () => {
  t = await createTestApp();
  t.clock.set(new Date('2027-05-03T02:00:00.000Z')); // 07:00 Pakistan time, Monday 3 May 2027
  await t.signInAll();
  prisma = createTestPrisma();
  registry = t.app.get(HomeWidgetRegistry);
  recorder = t.app.get(ActivityRecorder);
  for (const e of await prisma.employee.findMany({ select: { id: true, empId: true } })) empUuid.set(e.empId, e.id);
  await setUpTheBooks();
}, 300000);

afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ------------------------------------------------------------------------------------------------------------------------ layouts

describe('GET /dashboard/home: every role gets its own layout, in order', () => {
  it('the layouts of the server and of the contracts are the same lists', () => {
    expect(HOME_LAYOUTS).toEqual(PURE_LAYOUTS);
  });

  for (const { who, variant } of PERSONAS) {
    it(`${who}: variant ${variant} and exactly its widgets, none of them failed`, async () => {
      const home = await homeOf(who);
      expect(home.variant).toBe(variant);
      expect(keysOf(home)).toEqual([...HOME_LAYOUTS[variant]]);
      for (const w of home.widgets) expect(w.state, `${w.key}: ${JSON.stringify(w)}`).not.toBe('error');
      expect(new Date(home.generatedAt).toISOString()).toBe(home.generatedAt);
      // every widget fits the contract (the payroll run included: the contract has no totals), and so does the whole answer, exactly as sent
      for (const w of home.widgets) {
        const parsed = homeWidgetViewSchema.safeParse(w);
        expect(parsed.success, `${w.key}: ${JSON.stringify(parsed.error?.issues.slice(0, 5))}`).toBe(true);
      }
      expect(() => homeDashboardViewSchema.parse(home)).not.toThrow();
      const payroll = home.widgets.find((w) => w.key === 'payroll_stage');
      if (payroll) expect([payroll.state, payroll.state === 'ok' && (payroll.data as { run: unknown }).run !== null]).toEqual(['ok', true]);
    });
  }

  it('the SQA engineer and the other developers get the developer layout too', async () => {
    for (const who of [DEV2, DEV3, SQA1]) {
      const home = await homeOf(who);
      expect(home.variant).toBe('employee');
      expect(keysOf(home)).toEqual([...HOME_LAYOUTS.employee]);
    }
  });

  it('modules that are not built are "unavailable" with the name of their module, never an error', async () => {
    for (const { who, variant } of PERSONAS) {
      const home = await homeOf(who);
      const expected = HOME_LAYOUTS[variant].filter((k) => k in HOME_PLACEHOLDER_MODULES);
      const got = home.widgets.filter((w) => w.state === 'unavailable').map((w) => w.key);
      expect(got, `${who}`).toEqual(expected);
      for (const key of expected) {
        const module = HOME_PLACEHOLDER_MODULES[key as keyof typeof HOME_PLACEHOLDER_MODULES];
        expect(widgetOf(home, key)).toEqual({ key, state: 'unavailable', module, message: `Available when ${module} is switched on` });
      }
    }
  });

  it('without the backup service the backup widget is "unavailable" (Module 12), not an error', async () => {
    const restore = registry.replace(placeholder('backup', 'Module 12'));
    try {
      const home = await homeOf(CTO);
      expect(widgetOf(home, 'backup')).toEqual({ key: 'backup', state: 'unavailable', module: 'Module 12', message: 'Available when Module 12 is switched on' });
    } finally {
      restore();
    }
    expect(widgetOf(await homeOf(CTO), 'backup').state).toBe('ok');
  });

  it('the two finance cards (finance_kpis, revenue_expense) never appear for any role', async () => {
    for (const { who } of PERSONAS) {
      const text = JSON.stringify(await homeOf(who));
      expect(text, who).not.toContain('finance_kpis');
      expect(text, who).not.toContain('revenue_expense');
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------------ contents

describe('what the widgets show (the viewer is the actor, so each module\'s own scope applies)', () => {
  it('developer: own check-in, own tasks (with the late one), own leave balance (with the pending days)', async () => {
    const home = await homeOf(DEV1);
    // 7:00 AM: before the 9:00 AM start, so check-in is not open yet.
    expect(dataOf(home, 'check_in')).toMatchObject({ date: '2027-05-03', workingDay: true, checkIn: null, canCheckIn: false });
    const tasks = dataOf(home, 'my_tasks');
    expect(tasks).toMatchObject({ open: 1, overdue: 1 });
    expect(tasks.items.map((i: { id: string }) => i.id)).toEqual([made.overdueTask]);
    expect(tasks.items.every((i: { assignee: string }) => i.assignee === DEV1)).toBe(true);
    const leave = dataOf(home, 'leave_balance');
    expect(leave.year).toBe(2027);
    expect(leave.balances.find((b: { key: string }) => b.key === 'casual')).toMatchObject({ total: 10, pending: 2, used: 0, remaining: 8 });
    expect(dataOf(home, 'my_scorecard')).toMatchObject({ latest: null });
  });

  it('CTO: the team tables hold exactly the people below the CTO (developers and SQA, nobody from Sales or Finance)', async () => {
    const home = await homeOf(CTO);
    const below = (
      await prisma.employee.findMany({ where: { status: { not: 'left' }, ancestors: { some: { ancestorId: empUuid.get(CTO)!, depth: { gt: 0 } } } }, select: { empId: true } })
    ).map((e) => e.empId).sort();
    expect(below).toContain(DEV1);
    expect(below).not.toContain(SALES);
    expect(below).not.toContain(FINANCE);
    expect(dataOf(home, 'team_today').rows.map((r: { empId: string }) => r.empId).sort()).toEqual(below);
    expect(dataOf(home, 'team_workload').rows.map((r: { empId: string }) => r.empId).sort()).toEqual(below);
    expect(dataOf(home, 'team_kpis')).toMatchObject({ scope: 'team', people: below.length, openTasks: 3, overdueTasks: 1 });
    const overdue = dataOf(home, 'team_overdue');
    expect(overdue.total).toBe(1);
    expect(overdue.items.map((i: { id: string }) => i.id)).toEqual([made.overdueTask]);
    for (const s of dataOf(home, 'online_now').sessions) expect(below).toContain(s.empId);
    expect(dataOf(home, 'online_now').total).toBeGreaterThanOrEqual(below.length);
  });

  it('CTO: review queue (the review and the extension), approvals equal to GET /approvals, security alerts, chain and backup', async () => {
    const home = await homeOf(CTO);
    const queue = dataOf(home, 'review_queue');
    expect(queue.total).toBe(2);
    expect(queue.items.map((i: { type: string }) => i.type).sort()).toEqual(['extension', 'task_review']);
    expect(queue.items.some((i: { refId: string }) => i.refId === made.reviewTask)).toBe(true);
    const inbox = await approvalsOf(CTO);
    const approvals = dataOf(home, 'approvals');
    expect(approvals.total).toBe(inbox.items.length);
    expect(approvals.routedUp).toBe(inbox.routedUp);
    expect(approvals.byType).toEqual({ task_review: 1, extension: 1 });
    const security = dataOf(home, 'security_alerts');
    expect(security.open).toBe(1);
    expect(security.items[0]).toMatchObject({ rule: 'Sign in outside working hours', severity: 'high', empId: DEV1 });
    expect(security.chain).toEqual({ status: 'broken', checkedAt: '2027-05-03T01:45:00.000Z' });
    expect(dataOf(home, 'backup')).toMatchObject({ configured: false, offsite: false, lastBackupAt: null, running: false, lastRestoreTest: null });
  });

  it('security_alerts says chain null while no audit chain check ever ran', () => {
    expect(chainBeforeAnyCheck).toBeNull();
  });

  it('Director: approvals holds every kind that waits for him, equals GET /approvals, and the payroll stage is the April run', async () => {
    const home = await homeOf(DIRECTOR);
    const inbox = await approvalsOf(DIRECTOR);
    const approvals = dataOf(home, 'approvals');
    expect(approvals.total).toBe(inbox.items.length);
    expect(approvals.byType).toEqual(inbox.items.reduce<Record<string, number>>((acc, i) => ({ ...acc, [i.type]: (acc[i.type] ?? 0) + 1 }), {}));
    for (const type of SOURCE_TYPES) expect(approvals.byType[type], type).toBe(1);
    expect(approvals.items.length).toBeLessThanOrEqual(5);
    expect(approvals.items.map((i: { id: string }) => i.id)).toEqual(inbox.items.slice(0, approvals.items.length).map((i) => i.id));
    expect(dataOf(home, 'team_kpis').scope).toBe('reporting_line');
    expect(dataOf(home, 'payroll_stage').run).toMatchObject({ id: made.payrollRun, number: 'PR-2027-04', month: '2027-04', stage: 'prepared', paid: false });
    expect(dataOf(home, 'payroll_stage').run.next).toMatchObject({ action: 'approve' });
  });

  it('Owner: oversight is what GET /approvals/oversight says, every item with the person who must decide, and no decision of his own', async () => {
    const home = await homeOf(OWNER);
    const list = await oversightOf(OWNER);
    const oversight = dataOf(home, 'oversight');
    expect(oversight.total).toBe(list.length);
    expect(oversight.items.length).toBeLessThanOrEqual(10);
    for (const type of SOURCE_TYPES) expect(oversight.byType[type], type).toBe(1);
    expect(oversight.items.every((i: { waitingFor: string }) => i.waitingFor !== OWNER)).toBe(true);
    expect(keysOf(home)).not.toContain('approvals');
    expect(keysOf(home)).not.toContain('review_queue');
    expect(dataOf(home, 'team_kpis').scope).toBe('company');
  });

  it('Finance: the payroll stage (status only), own tasks and leave; nothing about other people', async () => {
    const home = await homeOf(FINANCE);
    expect(dataOf(home, 'payroll_stage').run).toMatchObject({ number: 'PR-2027-04', stage: 'prepared' });
    for (const key of ['team_today', 'team_workload', 'team_kpis', 'approvals', 'oversight', 'security_alerts', 'online_now', 'backup', 'review_queue', 'team_overdue']) {
      expect(keysOf(home), key).not.toContain(key);
    }
    expect(widgetOf(home, 'billing')).toMatchObject({ state: 'unavailable', module: 'Module 13' });
  });
});

// ------------------------------------------------------------------------------------------------------------------------ privacy

describe('privacy: no salary or amount, no UUID of a person, no secret, nobody else on a personal home', () => {
  const FORBIDDEN_KEYS = new Set(
    [
      'salary', 'salaries', 'baseSalary', 'amount', 'amounts', 'net', 'netPay', 'gross', 'tax', 'taxes', 'allowances', 'bonus', 'deductions', 'otherDeductions', 'totals', 'totalBase', 'debit', 'credit', 'exchangeRate', 'balanceDue',
      'iban', 'cnic', 'bank', 'bankName', 'bankAccount', 'bankAccountLast4', 'accountNumber', 'password', 'passwordHash', 'secret', 'token', 'apiKey', 'csrfToken', 'cookie', 'ip', 'ipAddress', 'userAgent', 'device', 'city',
      'employeeId', 'userId', 'actorId', 'makerId', 'recipientId', 'assigneeId', 'assignedById', 'createdBy', 'updatedBy', 'decidedBy', 'preparedBy', 'reviewedBy', 'approvedBy', 'missingPay', 'description', 'checklist',
    ].map((k) => k.toLowerCase()),
  );

  it('no forbidden field in any home, and no amount of this file anywhere', async () => {
    const net = made.payrollNet;
    expect(Number(net)).toBeGreaterThan(700000); // a real run with these salaries, so the scan below looks for real figures
    for (const { who } of PERSONAS) {
      const home = await homeOf(who);
      const bad = [...allKeys(home)].filter((k) => FORBIDDEN_KEYS.has(k.toLowerCase()));
      expect(bad, who).toEqual([]);
      // ids are random hex and could by chance contain a run of these digits: they are masked before the amounts are looked for
      const text = JSON.stringify(home).replace(UUID_PATTERN, '<id>');
      for (const secret of [DEV1_SALARY, '987654', DEV2_SALARY, '86420', FINANCE_ENTRY, '43210', DIRECTOR_ENTRY, '43999', net, net.split('.')[0], DEV1_ACCOUNT]) {
        expect(text, `${who} shows ${secret}`).not.toContain(secret);
      }
    }
  });

  it('no internal id of any person, no session cookie, no CSRF token and no password hash in any home', async () => {
    const hashes = (await prisma.$queryRaw<Array<{ password_hash: string }>>`SELECT password_hash FROM credentials`).map((r) => r.password_hash);
    expect(hashes.length).toBeGreaterThan(5);
    const secrets: string[] = [...empUuid.values(), ...hashes];
    for (const { who } of PERSONAS) {
      const person = t.as(who) as SignedIn;
      secrets.push(person.cookie.split('=')[1], person.csrfToken);
    }
    for (const { who } of PERSONAS) {
      const text = JSON.stringify(await homeOf(who));
      for (const secret of secrets) expect(text.includes(secret), `${who} shows a secret or an internal id of a person`).toBe(false);
    }
  });

  it('a developer, Sales and Finance see their own Emp-ID only: no other person, name or Emp-ID, on their home', async () => {
    const names = (await prisma.employee.findMany({ select: { empId: true, fullName: true } }));
    for (const who of [DEV1, DEV2, DEV3, SQA1, SALES, FINANCE]) {
      const text = JSON.stringify(await homeOf(who));
      const seen = [...new Set(text.match(/ACV-\d{4,}/g) ?? [])];
      expect(seen.filter((e) => e !== who), who).toEqual([]);
      for (const other of names.filter((n) => n.empId !== who)) expect(text, `${who} shows the name of ${other.empId}`).not.toContain(other.fullName);
    }
  });

  it('the CTO gets no finance data: no payroll widget, no finance approval type, no entry or run number', async () => {
    const home = await homeOf(CTO);
    const text = JSON.stringify(home);
    for (const word of ['payroll', 'journal', 'month_close', 'JE-', 'PR-20', 'billing', 'pipeline', 'my_sales_day']) expect(text, word).not.toContain(word);
    const inbox = await approvalsOf(CTO);
    expect(inbox.items.filter((i) => ['journal_entry', 'payroll', 'month_close'].includes(i.type))).toEqual([]);
    const oversight = await oversightOf(CTO);
    expect(oversight.filter((i) => ['journal_entry', 'payroll', 'month_close'].includes(i.type))).toEqual([]);
  });

  it('the payroll stage never carries totals, whoever asks (Finance, Director, Owner)', async () => {
    for (const who of [FINANCE, DIRECTOR, OWNER]) {
      const run = dataOf(await homeOf(who), 'payroll_stage').run;
      expect(Object.keys(run).sort()).toEqual(['headcount', 'id', 'month', 'next', 'number', 'paid', 'stage']);
      expect(Object.keys(run.next).sort()).toEqual(['action', 'label']);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------------ gating

describe('gating: a widget the viewer may not see is left out (never "forbidden"), exactly as the pure rules say', () => {
  const TEAM_AND_SENSITIVE = ['team_kpis', 'team_today', 'team_workload', 'team_overdue', 'review_queue', 'approvals', 'oversight', 'payroll_stage', 'billing', 'pipeline', 'security_alerts', 'online_now', 'backup'];

  it('no developer or SQA gets a team, finance, backup or security widget', async () => {
    for (const who of [DEV1, DEV2, DEV3, SQA1]) {
      const home = await homeOf(who);
      for (const key of TEAM_AND_SENSITIVE) expect(keysOf(home), `${who} ${key}`).not.toContain(key);
    }
  });

  it('even a developer role given every finance, team and security permission keeps the developer layout and nothing more', async () => {
    const add = ['payroll.view', 'finance.view', 'billing.view', 'activity.security', 'activity.view_all', 'activity.view_team', 'task.view_team', 'attendance.view_team', 'approval.approve', 'backup.view', 'task.review', 'sales.all'];
    await withRolePermissions('employee', { add }, async () => {
      const home = await homeOf(DEV1);
      expect(keysOf(home)).toEqual([...HOME_LAYOUTS.employee]);
      const text = JSON.stringify(home);
      for (const key of TEAM_AND_SENSITIVE) expect(text).not.toContain(`"${key}"`);
    });
  });

  it('the CTO without backup.view and activity.security loses those two widgets, and only those', async () => {
    await withRolePermissions('cto', { remove: ['backup.view', 'activity.security'] }, async () => {
      const home = await homeOf(CTO);
      expect(keysOf(home)).toEqual(HOME_LAYOUTS.cto.filter((k) => k !== 'backup' && k !== 'security_alerts'));
      const text = JSON.stringify(home);
      expect(text).not.toContain('"backup"');
      expect(text).not.toContain('security_alerts');
      expect(text).not.toContain('Sign in outside working hours');
    });
    expect(keysOf(await homeOf(CTO))).toEqual([...HOME_LAYOUTS.cto]);
  });

  it('a leave balance the viewer may not have is left out too (own widgets are gated as well)', async () => {
    await withRolePermissions('employee', { remove: ['leave.request', 'task.view_own'] }, async () => {
      const home = await homeOf(DEV1);
      expect(keysOf(home)).toEqual(['check_in', 'my_scorecard', 'announcements', 'meetings']);
    });
  });

  it('the Director without payroll.view gets no payroll stage', async () => {
    await withRolePermissions('director', { remove: ['payroll.view'] }, async () => {
      const home = await homeOf(DIRECTOR);
      expect(keysOf(home)).toEqual(HOME_LAYOUTS.director.filter((k) => k !== 'payroll_stage'));
      // the run may still wait for him in the approvals list (he still holds payroll.approve); no other widget shows it
      expect(JSON.stringify(home.widgets.filter((w) => w.key !== 'approvals'))).not.toContain('PR-2027-04');
    });
  });

  it('Finance without the finance duty gets no payroll stage and no billing', async () => {
    const duty = await prisma.employeeDuty.findFirstOrThrow({ where: { employeeId: empUuid.get(FINANCE)!, endedAt: null, duty: { key: 'finance' } }, select: { id: true } });
    await prisma.employeeDuty.update({ where: { id: duty.id }, data: { endedAt: t.clock.now() } });
    try {
      const home = await homeOf(FINANCE);
      expect(keysOf(home)).toEqual(['check_in', 'my_tasks', 'leave_balance', 'announcements']);
      expect(JSON.stringify(home)).not.toContain('PR-2027-04');
    } finally {
      await prisma.employeeDuty.update({ where: { id: duty.id }, data: { endedAt: null } });
    }
    expect(keysOf(await homeOf(FINANCE))).toEqual([...HOME_LAYOUTS.finance]);
  });

  it('a provider refuses a viewer who does not pass its gate, even if someone calls it directly (third line of defence)', async () => {
    const dev = await prisma.employee.findUniqueOrThrow({ where: { empId: DEV1 }, select: { id: true, empId: true, fullName: true } });
    const actor = { ...dev, levelNumber: 5, roleKey: 'employee' };
    const ctx = { client: { ip: null, userAgent: null }, viewer: { roleKey: 'employee', level: 5, permissions: new Set(['attendance.self', 'task.view_own']) } };
    for (const key of ['payroll_stage', 'security_alerts', 'online_now', 'backup', 'team_today', 'oversight', 'approvals'] as const) {
      await expect(registry.get(key)!.build(actor, ctx), key).rejects.toThrow(/may not have the widget/);
    }
  });
});

// ------------------------------------------------------------------------------------------------------------------------ failures

describe('one failing or slow widget never fails the page', () => {
  const othersStayOk = (home: HomeDashboardView, broken: string) => {
    for (const w of home.widgets) {
      if (w.key !== broken) expect(['ok', 'unavailable'], `${w.key}: ${JSON.stringify(w)}`).toContain(w.state);
    }
  };

  it('a provider that throws gives "error" with a generic sentence for that widget only (no SQL, path or stack)', async () => {
    const bad: HomeWidgetProvider = {
      key: 'team_today',
      build: () => {
        throw new Error(`SELECT base_salary FROM employee_pay -- ${DEV1_SALARY} at C:/secret/path/service.ts:12`);
      },
    };
    const restore = registry.replace(bad);
    try {
      const home = await homeOf(CTO);
      expect(keysOf(home)).toEqual([...HOME_LAYOUTS.cto]);
      expect(widgetOf(home, 'team_today')).toEqual({ key: 'team_today', state: 'error', message: HOME_WIDGET_ERROR_MESSAGE });
      const text = JSON.stringify(home);
      for (const leak of ['SELECT', 'employee_pay', DEV1_SALARY, 'secret/path', 'service.ts', 'stack']) expect(text).not.toContain(leak);
      othersStayOk(home, 'team_today');
    } finally {
      restore();
    }
  });

  it('data that does not fit the strict contract (an extra salary field) is never sent: the widget is "error"', async () => {
    const restore = registry.replace(widget('my_tasks', async () => ({ open: 0, overdue: 0, items: [], salary: DEV1_SALARY })));
    try {
      const home = await homeOf(DEV1);
      expect(widgetOf(home, 'my_tasks')).toEqual({ key: 'my_tasks', state: 'error', message: HOME_WIDGET_ERROR_MESSAGE });
      expect(JSON.stringify(home)).not.toContain('987654');
      othersStayOk(home, 'my_tasks');
    } finally {
      restore();
    }
  });

  it('a payroll run that would carry totals is never sent either', async () => {
    const run = { id: made.payrollRun, number: 'PR-2027-04', month: '2027-04', stage: 'prepared', paid: false, headcount: 2, totals: { currency: 'PKR', net: made.payrollNet }, next: { action: null, label: 'x' } };
    const restore = registry.replace(widget('payroll_stage', async () => ({ run })));
    try {
      const home = await homeOf(FINANCE);
      expect(widgetOf(home, 'payroll_stage').state).toBe('error');
      expect(JSON.stringify(home)).not.toContain(made.payrollNet);
    } finally {
      restore();
    }
  });

  it('a provider slower than 2 seconds is cut and shown as "error"; the others answer', async () => {
    const slow: HomeWidgetProvider = { key: 'leave_balance', build: () => new Promise((resolve) => setTimeout(() => resolve({ state: 'ok', data: { year: 2027, balances: [] } }), 8000)) };
    const restore = registry.replace(slow);
    try {
      const started = Date.now();
      const home = await homeOf(DEV1);
      const took = Date.now() - started;
      expect(took).toBeGreaterThanOrEqual(1900);
      expect(took).toBeLessThan(7000);
      expect(widgetOf(home, 'leave_balance')).toEqual({ key: 'leave_balance', state: 'error', message: HOME_WIDGET_ERROR_MESSAGE });
      othersStayOk(home, 'leave_balance');
    } finally {
      restore();
    }
    expect(widgetOf(await homeOf(DEV1), 'leave_balance').state).toBe('ok');
  });
});

// ------------------------------------------------------------------------------------------------------------------------ http

describe('the route itself', () => {
  it('nobody signed in: 401', async () => {
    const res = await t.as(null).get(`${API}/dashboard/home`).expect(401);
    expect(res.body).toMatchObject({ statusCode: 401, code: 'unauthenticated' });
    await t.anonymous().get(`${API}/dashboard/home`).expect(401);
  });

  it('answers with Cache-Control: no-store', async () => {
    for (const who of [OWNER, DEV1]) {
      const res = await t.as(who).get(`${API}/dashboard/home`).expect(200);
      expect(res.headers['cache-control']).toBe('no-store');
    }
  });

  it('is marked as a poll: it does not count as activity and is not recorded', async () => {
    const handler = Object.getOwnPropertyDescriptor(DashboardController.prototype, 'home')!.value as object;
    const countsWhen = Reflect.getMetadata(SESSION_ACTIVITY, handler) as (r: unknown) => boolean;
    expect(countsWhen({})).toBe(false);
    expect(Reflect.getMetadata(NOT_RECORDED, handler)).toBe(true);
    await recorder.flush();
    const count = () => prisma.activityEvent.count({ where: { employeeId: empUuid.get(DEV3)! } });
    const before = await count();
    for (let i = 0; i < 3; i++) await t.as(DEV3).get(`${API}/dashboard/home`).expect(200);
    await recorder.flush();
    expect(await count()).toBe(before);
  });
});

// ------------------------------------------------------------------------------------------------------------------------ approvals

describe('the read-only approval sources (GET /approvals and /approvals/oversight)', () => {
  const expected = () => ({
    director: [`attendance_correction:${made.correction}`, `journal_entry:${made.financeEntry}`, `leave:${made.devLeave}`, 'month_close:2026-09', `payroll:${made.payrollRun}`].sort(),
    owner: [`journal_entry:${made.directorEntry}`, `leave:${made.directorLeave}`].sort(),
  });

  it('GET /approvals: the Director gets exactly the five items that wait for him, next to the task items of the other modules', async () => {
    const inbox = await approvalsOf(DIRECTOR);
    expect(ids(fromSources(inbox.items))).toEqual(expected().director);
  });

  it('GET /approvals: the Owner gets exactly the Director\'s own leave and journal entry', async () => {
    expect(ids(fromSources((await approvalsOf(OWNER)).items))).toEqual(expected().owner);
  });

  it('GET /approvals: the CTO, Finance, Sales and developers get none of them, and routedUp is not changed by these sources', async () => {
    // routedUp counts the tasks module's own requests only: DEV2 asked for an extension (1). DEV1's pending leave, DEV2's pending
    // correction and the Director's own leave add nothing (the screen adds its own count for those types).
    for (const [who, routedUp] of [[CTO, 0], [FINANCE, 0], [SALES, 0], [DEV1, 0], [DEV2, 1], [SQA1, 0]] as const) {
      const inbox = await approvalsOf(who);
      expect(fromSources(inbox.items), who).toEqual([]);
      expect(inbox.routedUp, who).toBe(routedUp);
    }
    expect((await approvalsOf(DIRECTOR)).routedUp).toBe(0);
  });

  it('every item has the shape the screen reads, a link into its module, and no amount', async () => {
    const items = fromSources([...(await approvalsOf(DIRECTOR)).items, ...(await approvalsOf(OWNER)).items]);
    const byType = new Map(items.map((i) => [i.type, i]));
    expect(byType.get('leave')).toMatchObject({ href: '/leave?tab=approvals' });
    expect(byType.get('attendance_correction')).toMatchObject({ href: '/attendance?tab=corrections', requester: DEV2 });
    expect(byType.get('journal_entry')?.href).toMatch(/^\/finance\/ledger\/[0-9a-f-]{36}$/);
    expect(byType.get('payroll')).toMatchObject({ href: `/payroll/runs/${made.payrollRun}`, requester: FINANCE, needsStepUp: true, title: 'Approve April 2027 payroll' });
    expect(byType.get('month_close')).toMatchObject({ href: '/finance/close', requester: FINANCE, refId: '2026-09', title: 'Close September 2026' });
    for (const item of items) {
      expect(item.id).toBe(`${item.type}:${item.refId}`);
      expect(item.requester).toMatch(/^ACV-\d{4}$/);
      expect(item.title.length).toBeGreaterThan(0);
    }
    const text = JSON.stringify(items).replace(UUID_PATTERN, '<id>');
    for (const amount of [FINANCE_ENTRY, DIRECTOR_ENTRY, DEV1_SALARY, made.payrollNet, '43210', '43999']) expect(text).not.toContain(amount);
    expect([...allKeys(items)]).not.toContain('amount');
  });

  it('oversight: the Owner sees exactly the five items waiting for the Director, each with waitingFor, and not his own', async () => {
    const list = fromSources(await oversightOf(OWNER));
    expect(ids(list)).toEqual(expected().director);
    expect(list.every((i) => i.waitingFor === DIRECTOR)).toBe(true);
  });

  it('oversight: the Director and the CTO see none of these types, and the others see nothing at all', async () => {
    expect(fromSources(await oversightOf(DIRECTOR))).toEqual([]);
    expect(fromSources(await oversightOf(CTO))).toEqual([]);
    for (const who of [FINANCE, SALES, DEV1]) expect(await oversightOf(who)).toEqual([]);
  });

  it('deciding through the inbox is refused with 409 decide_in_module and the module\'s own screen; nothing changes', async () => {
    await t.stepUp(DIRECTOR);
    const cases: Array<[string, string]> = [
      [`leave:${made.devLeave}`, '/leave?tab=approvals'],
      [`attendance_correction:${made.correction}`, '/attendance?tab=corrections'],
      [`journal_entry:${made.financeEntry}`, `/finance/ledger/${made.financeEntry}`],
      [`payroll:${made.payrollRun}`, `/payroll/runs/${made.payrollRun}`],
      ['month_close:2026-09', '/finance/close'],
    ];
    for (const [id, href] of cases) {
      for (const decision of ['approve', 'reject']) {
        const res = await t.as(DIRECTOR).post(`${API}/approvals/${encodeURIComponent(id)}/${decision}`).send({ reason: 'Deciding from the inbox' });
        expect(res.status, `${decision} ${id}: ${JSON.stringify(res.body)}`).toBe(409);
        expect(res.body).toMatchObject({ statusCode: 409, code: 'decide_in_module', href });
      }
    }
    expect((await prisma.leaveRequest.findUniqueOrThrow({ where: { id: made.devLeave } })).status).toBe('pending_manager');
    expect((await prisma.attendanceCorrection.findUniqueOrThrow({ where: { id: made.correction } })).status).toBe('pending');
    expect((await prisma.journalEntry.findUniqueOrThrow({ where: { id: made.financeEntry } })).status).toBe('pending_approval');
    expect((await prisma.payrollRun.findUniqueOrThrow({ where: { id: made.payrollRun } })).stage).toBe('prepared');
    expect((await prisma.financePeriod.findUniqueOrThrow({ where: { month: '2026-09' } })).status).toBe('closing');
  });

  it('nobody can decide an item that is not waiting for them: 403, also the Owner on an oversight item (read only)', async () => {
    for (const [who, id] of [
      [OWNER, `leave:${made.devLeave}`],
      [OWNER, `payroll:${made.payrollRun}`],
      [OWNER, `journal_entry:${made.financeEntry}`],
      [OWNER, 'month_close:2026-09'],
      [CTO, `leave:${made.devLeave}`],
      [DEV1, `leave:${made.devLeave}`],
      [FINANCE, `journal_entry:${made.financeEntry}`],
      [DIRECTOR, `leave:${made.directorLeave}`],
      [DIRECTOR, `journal_entry:${made.directorEntry}`],
    ] as const) {
      const res = await t.as(who).post(`${API}/approvals/${encodeURIComponent(id)}/approve`).send({});
      expect(res.status, `${who} ${id}: ${JSON.stringify(res.body)}`).toBe(403);
    }
  });

  it('once the module decides an item, it leaves the inbox, the oversight list and the home widgets', async () => {
    await t.as(DIRECTOR).post(`${API}/leave/requests/${made.devLeave}/approve`).send({}).expect(200);
    expect(ids(fromSources((await approvalsOf(DIRECTOR)).items))).toEqual(expected().director.filter((i) => i !== `leave:${made.devLeave}`));
    expect(fromSources(await oversightOf(OWNER)).map((i) => i.type).sort()).not.toContain('leave');
    expect(dataOf(await homeOf(DIRECTOR), 'approvals').byType.leave).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------------------- the idle rule (LAST: moves the clock)

describe('polling the home page does not keep a session alive (RECONCILIATION A.9)', () => {
  const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
  const rowOf = (cookie: string) => prisma.session.findUniqueOrThrow({ where: { tokenHash: sha256(cookie.split('=')[1]) } });

  it('a session last used 31 minutes ago whose only requests are home polls is ended (idle timeout)', async () => {
    const me = await t.signIn(DEV2);
    t.clock.advance(15 * MINUTE);
    await me.get(`${API}/dashboard/home`).expect(200);
    t.clock.advance(14 * MINUTE);
    await me.get(`${API}/dashboard/home`).expect(200);
    t.clock.advance(2 * MINUTE); // 31 minutes after the login: the two polls did not count as activity
    await me.get(`${API}/dashboard/home`).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('idle_timeout');
    await me.get(`${API}/auth/me`).expect(401);
  });

  it('control: a real request in between keeps the session, and a later home poll does not extend it', async () => {
    const me = await t.signIn(SQA1);
    t.clock.advance(29 * MINUTE);
    await me.get(`${API}/approvals`).expect(200); // not a poll: counts as activity
    t.clock.advance(29 * MINUTE);
    await me.get(`${API}/dashboard/home`).expect(200); // 29 minutes since the last real request
    t.clock.advance(2 * MINUTE); // 31 minutes since it, and the poll before did not extend it
    await me.get(`${API}/dashboard/home`).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('idle_timeout');
  });

  it('the top bar\'s check-in poll (GET /attendance/today) is the same: a session whose only requests are those polls is ended after 31 minutes', async () => {
    const me = await t.signIn(DEV2);
    t.clock.advance(15 * MINUTE);
    await me.get(`${API}/attendance/today`).expect(200);
    t.clock.advance(14 * MINUTE);
    await me.get(`${API}/attendance/today`).expect(200);
    t.clock.advance(2 * MINUTE); // 31 minutes after the login: the two polls did not count as activity
    await me.get(`${API}/attendance/today`).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('idle_timeout');
    await me.get(`${API}/auth/me`).expect(401);
  });

  it('an open finance screen whose top bar keeps reading today\'s check-in still gets the 10-minute finance rule', async () => {
    const me = await t.signIn(FINANCE);
    await me.get(`${API}/ledger/reports/ar-aging`).expect(200); // the last real use, on a finance screen
    // (the test clock runs on from real time, so the limit is checked just inside, at 9 minutes, and just past it, at 11)
    for (let minute = 0; minute < 9; minute++) {
      t.clock.advance(MINUTE);
      await me.get(`${API}/attendance/today`).expect(200); // the top bar, every minute, inside the finance limit
    }
    t.clock.advance(2 * MINUTE);
    await me.get(`${API}/ledger/reports/ar-aging`).expect(401); // 11 minutes since the last real finance request: the polls did not extend it
    expect((await rowOf(me.cookie)).revokedReason).toBe('idle_timeout');
    await me.get(`${API}/attendance/today`).expect(401);
  });

  it('after finance work the check-in poll itself has the 10-minute limit: a poll uses the limit of the screen last worked on', async () => {
    const me = await t.signIn(FINANCE);
    await me.get(`${API}/ledger/reports/ar-aging`).expect(200);
    t.clock.advance(9 * MINUTE);
    await me.get(`${API}/attendance/today`).expect(200); // inside the finance limit
    expect((await rowOf(me.cookie)).revokedReason).toBeNull();
    t.clock.advance(2 * MINUTE); // not a finance route (its own limit is 30 minutes), but the person's last work was finance work
    await me.get(`${API}/attendance/today`).expect(401);
    expect((await rowOf(me.cookie)).revokedReason).toBe('idle_timeout');
  });
});
