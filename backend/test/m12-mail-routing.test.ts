import { createHash } from 'node:crypto';
import { ESSENTIAL_NOTIFICATION_TYPES, notificationTypeSchema, type NotificationType } from '@aceva/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditChainService } from '../src/audit/audit-chain.service';
import { COMMS_NOTIFICATIONS_CONSUMER } from '../src/comms/comms-notifications.consumer';
import { OutboxConsumerRunner } from '../src/events/outbox-consumer-runner.service';
import { OutboxDispatcher } from '../src/events/outbox-dispatcher.service';
import { OutboxService } from '../src/events/outbox.service';
import type { PrismaClient } from '../src/generated/prisma/client';
import { JobRunner } from '../src/jobs/job-runner.service';
import type { MailMessage } from '../src/mail/mailer';
import { DAILY_SUMMARY_JOB, DailySummaryService } from '../src/notifications/daily-summary.service';
import { M12_NOTIFICATIONS_CONSUMER } from '../src/notifications/notification-consumers.service';
import { NotificationDeliveryService } from '../src/notifications/notification-delivery.service';
import { NOTIFICATIONS_CONSUMER } from '../src/notifications/notification-events.consumer';
import { NotificationService, type NewNotification } from '../src/notifications/notification.service';
import { summaryJobKey } from '../src/notifications/rules/daily-digest';
import { HANDLED_EVENT_TYPES, MAPPING_ROW_IDS, MAPPING_TABLE } from '../src/notifications/rules/notification-mappers';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, type TestApp } from './helpers/app';
import { pair, postEntry } from './helpers/finance-fixtures';
import { deliverAll, mailEveryKind } from './helpers/notifications';
import { createEmployee } from './helpers/people';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Module 12 on the Module 14 notification core: from events to bell notices and mail. Every test writes the REAL event with
 * `OutboxService.emit` and then runs by hand what the server runs on timers (`helpers/notifications.ts`): the older consumers of the
 * outbox dispatcher (tasks.mail, performance.mail, activity.alert-mail), the two readers of the outbox runner (Module 14's
 * `notifications` and Module 12's `m12-notifications`) and the delivery worker. Then it looks at the bell table, the delivery rows
 * (the record of what happened to each notice's email) and the mailbox.
 *
 * One test per row of the mapping table (design 6.2): who gets a notice, with what type, essential flag, link and words; whose email
 * the core sends; and what the OLDER mailers do with the same event (their rows are made as `sent_by:<mailer>`, so nobody gets two
 * mails). The six rows Module 14 already covered (R09, R10, R12, R16, R17, R18) keep their test: both readers run, and each person
 * must get exactly ONE notice, with Module 14's type.
 *
 * Then the rules that hold for every row: stale events, replay, events from before the reader started, a mail server that fails and
 * recovers, the essential types, the switches and the summary, people who left or have no address, no amount and no internal id
 * anywhere, and the daily summary.
 */
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEV1 = 'ACV-0006';
const DEV2 = 'ACV-0007';
const DEV3 = 'ACV-0008';
const FINANCE = 'ACV-0010';
const DEV4 = 'ACV-0011';
const DEV5 = 'ACV-0013';
const HOUR = 3_600_000;
const READERS = [NOTIFICATIONS_CONSUMER, M12_NOTIFICATIONS_CONSUMER] as const;

let t: TestApp;
let prisma: PrismaClient;
let outbox: OutboxService;
let dispatcher: OutboxDispatcher;
let runner: OutboxConsumerRunner;
let delivery: NotificationDeliveryService;
let jobs: JobRunner;
let summary: DailySummaryService;
const ids: Record<string, string> = {};
const empOf: Record<string, string> = {};
const emailOf: Record<string, string> = {};
/** Every message the mailer accepted during the whole file (the mailbox itself is cleared before each test). */
const archive: MailMessage[] = [];
let seq = 9000;

beforeAll(async () => {
  prisma = createTestPrisma();
  t = await createTestApp();
  mailEveryKind(t);
  await t.signInAll();
  outbox = t.app.get(OutboxService);
  dispatcher = t.app.get(OutboxDispatcher);
  runner = t.app.get(OutboxConsumerRunner);
  delivery = t.app.get(NotificationDeliveryService);
  jobs = t.app.get(JobRunner);
  summary = t.app.get(DailySummaryService);
  for (const e of await prisma.employee.findMany({ select: { id: true, empId: true, officialEmail: true } })) {
    ids[e.empId] = e.id;
    empOf[e.id] = e.empId;
    if (e.officialEmail) emailOf[e.empId] = e.officialEmail;
  }
  const send = t.mailer.send.bind(t.mailer);
  t.mailer.send = async (message) => {
    await send(message);
    archive.push(message);
  };
  await deliverAll(t); // the readers start here: what the sign-ins wrote before is not replayed
}, 180000);

beforeEach(async () => {
  t.clock.reset();
  t.mailer.failing = false;
  await prisma.scheduledJob.deleteMany({ where: { type: { in: ['task.reminder', 'task.repeat'] }, status: 'pending' } });
  await prisma.notificationPreference.deleteMany();
  await deliverAll(t); // everything that is waiting (logins, alerts they raised) is delivered first
  t.mailer.clear();
});
afterEach(() => t.clock.reset());
afterAll(async () => {
  t.clock.reset();
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

// ------------------------------------------------------------------------------------------------------------ helpers

type Emit = Parameters<OutboxService['emit']>[0];

/** Writes an event and returns its id. */
async function emit(type: string, actor: string, payload: Record<string, unknown>): Promise<string> {
  const known = new Set((await prisma.outboxEvent.findMany({ where: { type }, select: { id: true } })).map((e) => e.id));
  await outbox.emit({ type, actor, payload } as unknown as Emit);
  const made = (await prisma.outboxEvent.findMany({ where: { type }, select: { id: true } })).find((e) => !known.has(e.id));
  if (!made) throw new Error(`The ${type} event was not written`);
  return made.id;
}

/** Writes an event and runs everything that delivers it (and whatever else is waiting). */
async function deliver(type: string, actor: string, payload: Record<string, unknown>): Promise<string> {
  const id = await emit(type, actor, payload);
  await deliverAll(t);
  return id;
}

/** Puts a delivered event back as if no reader and no consumer had seen it (a crash before it was recorded, or a redelivery). */
async function replay(eventId: string): Promise<void> {
  await prisma.outboxEvent.update({ where: { id: eventId }, data: { processedAt: null, attempts: 0, nextAttemptAt: null, lockedUntil: null, lockedBy: null } });
  await prisma.outboxDelivery.deleteMany({ where: { eventId } });
  await prisma.outboxConsumption.deleteMany({ where: { eventId, consumer: { in: [...READERS] } } });
  await deliverAll(t);
}

interface BellRow {
  id: string;
  to: string;
  type: string;
  essential: boolean;
  title: string;
  body: string | null;
  link: string | null;
  dedupeKey: string;
  /** The notice's one email delivery: its status and note. */
  mail: { status: string; note: string | null };
}
async function bellOf(eventId: string): Promise<BellRow[]> {
  const rows = await prisma.notification.findMany({ where: { sourceEventId: eventId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { deliveries: true } });
  return rows.map((r) => {
    expect(r.deliveries, `one email delivery per notice: ${r.title}`).toHaveLength(1);
    return { id: r.id, to: empOf[r.recipientId] ?? r.recipientId, type: r.type, essential: r.essential, title: r.title, body: r.body, link: r.link, dedupeKey: r.dedupeKey, mail: { status: r.deliveries[0].status, note: r.deliveries[0].note } };
  });
}

interface Bell {
  type: string;
  essential: boolean;
  link: string;
  title?: string | RegExp;
  body?: string | RegExp;
}
const exact = (text: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
/** Exactly these people have ONE notice each for the event (after both readers), and the notices say what is expected. */
async function expectBell(eventId: string, expected: Record<string, Bell>): Promise<BellRow[]> {
  const rows = await bellOf(eventId);
  expect(rows.map((r) => r.to).sort()).toEqual(Object.keys(expected).sort());
  for (const row of rows) {
    const want = expected[row.to];
    expect(row.type, row.to).toBe(want.type);
    expect(row.essential, `${row.to} essential`).toBe(want.essential);
    expect(row.link, row.to).toBe(want.link);
    if (want.title !== undefined) expect(row.title, row.to).toMatch(typeof want.title === 'string' ? exact(want.title) : want.title);
    if (want.body !== undefined) expect(row.body ?? '', row.to).toMatch(typeof want.body === 'string' ? exact(want.body) : want.body);
    expect(row.dedupeKey, row.to).toMatch(/^[A-Za-z0-9._:-]+$/);
  }
  return rows;
}

const SENT_BY_TASKS = /^sent_by:tasks\.mail$/;
const SENT_BY_PERFORMANCE = /^sent_by:performance\.mail$/;
const HELD = /^daily_summary$/;

/**
 * What happened to the emails of the event's notices: the core sent it to these people (one message each, subject "[Aceva] <title>",
 * the link in the plain text), skipped these on purpose (with the note), and nothing is left waiting, failed or half sent.
 */
async function expectMail(eventId: string, sent: string[], skipped: Record<string, RegExp> = {}): Promise<void> {
  const rows = await bellOf(eventId);
  expect(rows.filter((r) => r.mail.status === 'sent').map((r) => r.to).sort(), 'mailed by the core').toEqual([...sent].sort());
  const notes = Object.fromEntries(rows.filter((r) => r.mail.status === 'skipped').map((r) => [r.to, r.mail.note ?? '']));
  expect(Object.keys(notes).sort(), 'skipped').toEqual(Object.keys(skipped).sort());
  for (const [who, note] of Object.entries(skipped)) expect(notes[who], who).toMatch(note);
  expect(rows.filter((r) => !['sent', 'skipped'].includes(r.mail.status))).toEqual([]);
  for (const who of sent) {
    const row = rows.find((b) => b.to === who)!;
    const mails = t.mailer.sent.filter((m) => m.to === emailOf[who] && m.subject === `[Aceva] ${row.title}`);
    expect(mails, `mail to ${who}`).toHaveLength(1);
    if (row.link) expect(mails[0].text).toContain(row.link);
    expect(mails[0].html).toBeUndefined(); // the core mails plain text
  }
  // nobody else got a core mail with the title of a notice of this event
  const subjects = new Set(rows.map((r) => `[Aceva] ${r.title}`));
  expect(t.mailer.sent.filter((m) => subjects.has(m.subject)).map((m) => m.to).sort()).toEqual(sent.map((who) => emailOf[who]).sort());
}

/** Everybody who got any mail since the mailbox was cleared (sorted addresses). */
const mailedTo = () => t.mailer.sent.map((m) => m.to).sort();
const mailBoxOf = (empId: string) => t.mailer.sent.filter((m) => m.to === emailOf[empId]);

/** The email choices of a person: the types switched off and the daily summary. */
const setChoices = (employeeId: string, emailOff: NotificationType[], dailySummary: boolean) =>
  prisma.notificationPreference.upsert({ where: { employeeId }, update: { emailOff, dailySummary }, create: { employeeId, emailOff, dailySummary } });

/** A manager who is not in the demo people: a fixture person given a duty with approval.approve. */
async function createManager(name: string, officialEmail: string) {
  const person = await createEmployee(prisma, { name, officialEmail, reportsToEmpId: DIRECTOR });
  const permission = await prisma.permission.findUniqueOrThrow({ where: { key: 'approval.approve' } });
  const duty = await prisma.duty.upsert({ where: { key: 'test_summary_manager' }, update: {}, create: { key: 'test_summary_manager', name: 'Test summary manager', dutyPermissions: { create: { permissionId: permission.id } } } });
  await prisma.employeeDuty.create({ data: { employeeId: person.id, dutyId: duty.id, reason: 'Test fixture' } });
  return person;
}

/** What a Module 13, 15 or 16 writer does: one notice through the core, with neither of Module 12's flags. */
const writeNotice = (recipientId: string, over: Partial<NewNotification> & { type: NotificationType; dedupeKey: string }) =>
  t.app.get(PrismaService).$transaction((tx) => t.app.get(NotificationService).create(tx, { recipientId, title: 'A notice from another module', link: '/billing', ...over }));

async function makeTask(over: Record<string, unknown> = {}) {
  const now = t.clock.now();
  const deadline = (over.deadline as Date | undefined) ?? new Date(now.getTime() + 72 * HOUR);
  return prisma.task.create({
    data: {
      number: `TSK-${++seq}`,
      title: 'Fix login bug',
      assigneeId: ids[DEV2],
      assignedById: ids[CTO],
      size: 'M',
      points: 3,
      estimatedHours: 16,
      startDate: now,
      originalDeadline: deadline,
      ...over,
      deadline,
    } as never,
  });
}
const taskRef = (task: { id: string; number: string }) => ({ taskId: task.id, number: task.number });
const created = (task: { id: string; number: string }, assignee: string, assignedBy: string, personal = false) => ({
  ...taskRef(task),
  assignee,
  assignedBy,
  personal,
  size: 'M',
  points: 3,
  estimatedHours: 16,
  startDate: new Date().toISOString(),
  deadline: new Date(Date.now() + 72 * HOUR).toISOString(),
  repeatRuleId: null,
});
const statusChange = (task: { id: string; number: string }, to: string, reason: string | null = null, assignee = DEV2, assignedBy = CTO) => ({ ...taskRef(task), assignee, assignedBy, personal: false, from: 'in_progress', to, reason });
const correctionAsked = (approverEmpId: string, empId = DEV3, date = '2026-11-23') => ({ empId, date, approverEmpId });
const entry = (entryNumber: string, over: Record<string, unknown> = {}) => ({ entryNumber, source: 'manual', makerEmpId: FINANCE, requiredLevel: 2, ownerNotice: null, ...over });

// ------------------------------------------------------------------------------------------------------------ the readers

describe('the readers on the ONE outbox runner', () => {
  const readers = () => (runner as unknown as { consumers: Map<string, { name: string; types: string[] }> }).consumers;

  it('registers m12-notifications once, for the events of the mappers; the two older notification consumers are gone', () => {
    const own = readers().get(M12_NOTIFICATIONS_CONSUMER)!;
    expect(M12_NOTIFICATIONS_CONSUMER).toBe('m12-notifications');
    expect([...own.types].sort()).toEqual([...HANDLED_EVENT_TYPES].sort());
    const dispatched = (dispatcher as unknown as { consumers: Array<{ name: string }> }).consumers.map((c) => c.name);
    expect(dispatched.filter((n) => n.startsWith('notifications.'))).toEqual([]);
    expect(MAPPING_TABLE.map((r) => r.row)).toEqual([...MAPPING_ROW_IDS]); // the rows below, and R09, R10, R12, R16, R17, R18, are all of them
  });

  it('no event type is read by two readers of notices (that would notify twice)', () => {
    const types = [NOTIFICATIONS_CONSUMER, M12_NOTIFICATIONS_CONSUMER, COMMS_NOTIFICATIONS_CONSUMER].flatMap((name) => readers().get(name)!.types);
    expect(types.filter((type, i) => types.indexOf(type) !== i)).toEqual([]);
    expect(types.length).toBeGreaterThanOrEqual(17 + 6 + 5);
  });

  it('events written before the reader started are never replayed', async () => {
    const reader = await prisma.outboxConsumer.findUniqueOrThrow({ where: { name: M12_NOTIFICATIONS_CONSUMER } });
    const before = new Date(reader.startedAt.getTime() - 60_000);
    const old = await prisma.outboxEvent.create({ data: { type: 'ledger.entry.submitted', version: 1, actor: FINANCE, occurredAt: t.clock.now(), createdAt: before, payload: entry('JE-2026-0001') } });
    const fresh = await emit('ledger.entry.submitted', FINANCE, entry('JE-2026-0002'));
    await deliverAll(t);
    expect(await bellOf(old.id)).toEqual([]);
    expect(await prisma.outboxConsumption.count({ where: { eventId: old.id, consumer: M12_NOTIFICATIONS_CONSUMER } })).toBe(0);
    expect(await bellOf(fresh)).toHaveLength(1);
    await prisma.outboxEvent.delete({ where: { id: old.id } });
  });
});

// ------------------------------------------------------------------------------------------------------------ tasks (R01 to R08)

describe('tasks: R01 to R08 (the older task mailer keeps its mail: the core sends none)', () => {
  it('R01 task.created tells the assignee (not the person who made it); a personal to-do and a self-assignment tell nobody', async () => {
    const task = await makeTask();
    const id = await deliver('task.created', CTO, created(task, DEV2, CTO));
    await expectBell(id, { [DEV2]: { type: 'task_assigned', essential: false, link: '/tasks', title: `New task ${task.number} "Fix login bug"`, body: /^Omar Farooq assigned you a M task, due \d+ \w+ \d{4}\.$/ } });
    await expectMail(id, [], { [DEV2]: SENT_BY_TASKS });
    expect(mailedTo()).toEqual(['mariam@acevatech.com']); // the task mailer's own mail, once

    const mine = await makeTask({ number: `TODO-${++seq}`, personal: true, assigneeId: ids[DEV2], assignedById: ids[DEV2] });
    const personal = await deliver('task.created', DEV2, created(mine, DEV2, DEV2, true));
    expect(await bellOf(personal)).toEqual([]);
    const self = await makeTask({ assigneeId: ids[CTO], assignedById: ids[CTO] });
    const own = await deliver('task.created', CTO, created(self, CTO, CTO));
    expect(await bellOf(own)).toEqual([]);
  });

  it('R02 task.reminder.due (half time, 24 hours, deadline) tells the assignee', async () => {
    const task = await makeTask();
    for (const [kind, title] of [
      ['half_time', `Half the time has passed: ${task.number} "Fix login bug"`],
      ['day_before', `Due in 24 hours: ${task.number} "Fix login bug"`],
      ['deadline', `Due now: ${task.number} "Fix login bug"`],
    ] as const) {
      t.mailer.clear();
      const id = await deliver('task.reminder.due', 'system', { ...taskRef(task), kind, recipients: [DEV2], deadline: task.deadline.toISOString(), day: '2026-09-08' });
      await expectBell(id, { [DEV2]: { type: 'task_due_soon', essential: false, link: '/tasks', title } });
      await expectMail(id, [], { [DEV2]: SENT_BY_TASKS });
      expect(mailedTo()).toEqual(['mariam@acevatech.com']);
    }
  });

  it('R03 task.reminder.due overdue tells the assignee, the assigner and the manager; the managers\' mails wait for their daily summary', async () => {
    const task = await makeTask();
    const id = await deliver('task.reminder.due', 'system', { ...taskRef(task), kind: 'overdue', recipients: [DEV2, CTO, DIRECTOR], deadline: task.deadline.toISOString(), day: '2026-09-08' });
    await expectBell(id, {
      [DEV2]: { type: 'task_overdue', essential: false, link: '/tasks', title: `Overdue: ${task.number} "Fix login bug"` },
      [CTO]: { type: 'task_overdue', essential: false, link: '/tasks' },
      [DIRECTOR]: { type: 'task_overdue', essential: false, link: '/tasks' },
    });
    await expectMail(id, [], { [DEV2]: SENT_BY_TASKS, [CTO]: HELD, [DIRECTOR]: HELD });
    // the task mailer asks the same choices first: the CTO and the Director read the summary, so only the assignee gets a mail now
    expect(mailedTo()).toEqual(['mariam@acevatech.com']);
  });

  it('R04 task.status_changed to approved, rework, on hold or cancelled tells the assignee, unless the assignee did it', async () => {
    const task = await makeTask();
    for (const [to, title] of [
      ['approved', `Task approved: ${task.number} "Fix login bug"`],
      ['rework', `Sent back for rework: ${task.number} "Fix login bug"`],
      ['on_hold', `Put on hold: ${task.number} "Fix login bug"`],
      ['cancelled', `Task cancelled: ${task.number} "Fix login bug"`],
    ] as const) {
      t.mailer.clear();
      const id = await deliver('task.status_changed', CTO, statusChange(task, to, to === 'approved' ? null : 'Because.'));
      await expectBell(id, { [DEV2]: { type: 'task_reviewed', essential: false, link: '/tasks', title } });
      await expectMail(id, [], { [DEV2]: SENT_BY_TASKS });
      expect(mailedTo()).toEqual(['mariam@acevatech.com']);
    }
    // the hand-over closes a task as the system: the assignee is told "by the system"
    const system = await deliver('task.status_changed', 'system', statusChange(task, 'cancelled', 'Closed on hand-over.'));
    const [row] = await expectBell(system, { [DEV2]: { type: 'task_reviewed', essential: false, link: '/tasks' } });
    expect(row.body).toContain('Cancelled by The system.');
    // the assignee putting their own task on hold tells nobody
    const own = await deliver('task.status_changed', DEV2, statusChange(task, 'on_hold', 'My reason.'));
    expect(await bellOf(own)).toEqual([]);
  });

  it('R05 task.status_changed to submitted asks the reviewer (an approval, essential), never the assignee; the reviewer is mailed by the older mailer', async () => {
    const task = await makeTask();
    const id = await deliver('task.status_changed', DEV2, statusChange(task, 'submitted'));
    await expectBell(id, { [CTO]: { type: 'approval_waiting', essential: true, link: '/approvals', title: `Waiting for your review: ${task.number} "Fix login bug"`, body: 'Mariam Shah handed it in.' } });
    await expectMail(id, [], { [CTO]: SENT_BY_TASKS });
    expect(mailedTo()).toEqual(['omar@acevatech.com']); // essential: sent although the CTO reads the daily summary
  });

  it('R06 task.extension_requested asks the person who acts as the assigner (an approval, essential)', async () => {
    const task = await makeTask();
    const id = await deliver('task.extension_requested', DEV2, {
      ...taskRef(task),
      extensionId: '8a1d8b2f-3c4e-4d5f-9a71-829304b5c6d7',
      assignee: DEV2,
      assignedBy: CTO,
      currentDeadline: task.deadline.toISOString(),
      requestedDeadline: new Date(task.deadline.getTime() + 48 * HOUR).toISOString(),
      late: false,
    });
    await expectBell(id, { [CTO]: { type: 'extension_requested', essential: true, link: '/approvals', title: `Extension asked: ${task.number} "Fix login bug"`, body: /^Mariam Shah asked for more time\. Deadline wanted: \d+ \w+ \d{4}\.$/ } });
    await expectMail(id, [], { [CTO]: SENT_BY_TASKS });
  });

  it('R07 task.extension_decided tells the person who asked, not the person who decided', async () => {
    const task = await makeTask();
    const id = await deliver('task.extension_decided', CTO, {
      ...taskRef(task),
      extensionId: '8a1d8b2f-3c4e-4d5f-9a71-829304b5c6d8',
      requestedBy: DEV2,
      decidedBy: CTO,
      decision: 'approved',
      newDeadline: new Date(task.deadline.getTime() + 48 * HOUR).toISOString(),
      late: false,
    });
    await expectBell(id, { [DEV2]: { type: 'extension_answered', essential: false, link: '/tasks', title: `Extension approved: ${task.number} "Fix login bug"` } });
    await expectMail(id, [], { [DEV2]: SENT_BY_TASKS });
  });

  it('R08 task.comment_added tells the people mentioned once each, not the author', async () => {
    const task = await makeTask();
    const id = await deliver('task.comment_added', CTO, { ...taskRef(task), commentId: '7b2e9c30-4d5f-4e60-8b82-93a415c6d7e8', assignee: DEV2, assignedBy: CTO, mentions: [DEV3, CTO, DEV3, DEV5] });
    await expectBell(id, {
      [DEV3]: { type: 'message_mention', essential: false, link: '/tasks', title: `Omar Farooq mentioned you on ${task.number} "Fix login bug"` },
      [DEV5]: { type: 'message_mention', essential: false, link: '/tasks' },
    });
    await expectMail(id, [], { [DEV3]: SENT_BY_TASKS, [DEV5]: SENT_BY_TASKS });
  });
});

// ------------------------------------------------------------------------------------------------------------ leave and attendance (R09 to R12)

describe('leave and attendance: R09, R10 and R12 are Module 14\'s (one notice, never two); R11 is Module 12\'s', () => {
  it('R09 leave.requested asks the approver exactly once (essential, mailed); an old "forwarded" decision asks the next approver once', async () => {
    const id = await deliver('leave.requested', DEV3, { requestNumber: 'LV-2026-0101', empId: DEV3, approverEmpId: DIRECTOR, from: '2026-12-01', to: '2026-12-02' });
    await expectBell(id, { [DIRECTOR]: { type: 'leave_requested', essential: true, link: '/approvals', title: 'A leave request is waiting for your approval' } });
    await expectMail(id, [DIRECTOR]);
    expect(mailedTo()).toEqual(['bilal@acevatech.com']);

    t.mailer.clear();
    const forwarded = await deliver('leave.decided', CTO, { requestNumber: 'LV-2026-0101', empId: DEV3, decision: 'forwarded', byEmpId: CTO, nextApproverEmpId: DIRECTOR });
    await expectBell(forwarded, { [DIRECTOR]: { type: 'leave_requested', essential: true, link: '/approvals' } });
    await expectMail(forwarded, [DIRECTOR]);

    // nobody to ask: nothing
    const nobody = await deliver('leave.requested', DEV3, { requestNumber: 'LV-2026-0102', empId: DEV3, approverEmpId: null, from: '2026-12-03', to: '2026-12-03' });
    expect(await bellOf(nobody)).toEqual([]);
  });

  it('R10 leave.decided tells the employee exactly once, not the person who decided; a manager\'s answer waits for their summary', async () => {
    const id = await deliver('leave.decided', DIRECTOR, { requestNumber: 'LV-2026-0103', empId: DEV3, decision: 'approved', byEmpId: DIRECTOR, nextApproverEmpId: null });
    await expectBell(id, { [DEV3]: { type: 'leave_answered', essential: false, link: '/leave', title: 'Your leave request LV-2026-0103 was approved' } });
    await expectMail(id, [DEV3]);
    expect(mailedTo()).toEqual(['ali@acevatech.com']);

    t.mailer.clear();
    const declined = await deliver('leave.decided', DIRECTOR, { requestNumber: 'LV-2026-0104', empId: DEV3, decision: 'rejected', byEmpId: DIRECTOR, nextApproverEmpId: null });
    await expectBell(declined, { [DEV3]: { type: 'leave_answered', essential: false, link: '/leave', title: 'Your leave request LV-2026-0104 was rejected' } });

    // a cancellation notifies nobody (Module 14's rule), whoever did it
    t.mailer.clear();
    const own = await deliver('leave.decided', DEV3, { requestNumber: 'LV-2026-0105', empId: DEV3, decision: 'cancelled', byEmpId: DEV3, nextApproverEmpId: null });
    expect(await bellOf(own)).toEqual([]);
    const byOther = await deliver('leave.decided', DIRECTOR, { requestNumber: 'LV-2026-0107', empId: DEV3, decision: 'cancelled', byEmpId: DIRECTOR, nextApproverEmpId: null });
    expect(await bellOf(byOther)).toEqual([]);
    expect(t.mailer.sent).toEqual([]);

    // the CTO reads the daily summary by default: the notice is made, the single mail is left to the summary
    const cto = await deliver('leave.decided', DIRECTOR, { requestNumber: 'LV-2026-0106', empId: CTO, decision: 'approved', byEmpId: DIRECTOR, nextApproverEmpId: null });
    await expectBell(cto, { [CTO]: { type: 'leave_answered', essential: false, link: '/leave' } });
    await expectMail(cto, [], { [CTO]: HELD });
    expect(mailBoxOf(CTO)).toEqual([]);
  });

  it('R11 attendance.correction.requested asks the approver (essential, mailed by the core)', async () => {
    const id = await deliver('attendance.correction.requested', DEV3, correctionAsked(CTO));
    await expectBell(id, { [CTO]: { type: 'approval_waiting', essential: true, link: '/approvals', title: 'Attendance correction waiting: Ali Raza', body: 'For 23 Nov 2026. Waiting for your decision.' } });
    await expectMail(id, [CTO]);
    expect(mailBoxOf(CTO)).toHaveLength(1); // the CTO reads the summary, an approval is still mailed at once
  });

  it('R12 attendance.correction.decided tells the employee exactly once, as a correction answer', async () => {
    const id = await deliver('attendance.correction.decided', CTO, { correctionId: '9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c62', empId: DEV3, date: '2026-11-23', decision: 'approved', byEmpId: CTO });
    await expectBell(id, { [DEV3]: { type: 'correction_answered', essential: false, link: '/attendance', title: 'Your attendance correction for 2026-11-23 was approved' } });
    await expectMail(id, [DEV3]);
  });
});

// ------------------------------------------------------------------------------------------------------------ finance (R13 to R17)

describe('finance: R13 to R15 are Module 12\'s, R16 and R17 Module 14\'s (approvals go to the people who may decide; no amount anywhere)', () => {
  it('R13 ledger.entry.submitted by Finance asks the Director only; by the Director it asks the Owner and not the Director', async () => {
    const id = await deliver('ledger.entry.submitted', FINANCE, entry('JE-2026-0901'));
    await expectBell(id, { [DIRECTOR]: { type: 'approval_waiting', essential: true, link: '/approvals', title: 'Journal entry JE-2026-0901 needs your approval', body: 'Prepared by Sana Malik.' } });
    await expectMail(id, [DIRECTOR]);

    t.mailer.clear();
    const owner = await deliver('ledger.entry.submitted', DIRECTOR, entry('JE-2026-0902', { makerEmpId: DIRECTOR, requiredLevel: 1, ownerNotice: 'large_amount' }));
    await expectBell(owner, { [OWNER]: { type: 'approval_waiting', essential: true, link: '/approvals', title: 'Journal entry JE-2026-0902 needs your approval' } }); // no second "for information" notice
    await expectMail(owner, [OWNER]);

    // an automatic posting is described by where it came from
    t.mailer.clear();
    const auto = await deliver('ledger.entry.submitted', FINANCE, entry('JE-2026-0903', { source: 'payroll_run' }));
    await expectBell(auto, { [DIRECTOR]: { type: 'approval_waiting', essential: true, link: '/approvals', body: 'Posting from payroll run, prepared by Sana Malik.' } });
  });

  it('R14 a large or capital or loan entry also gives the Owner an information-only notice: view only, no amount', async () => {
    for (const [notice, words] of [
      ['large_amount', 'A large entry. View only: the Director approves it.'],
      ['capital_or_loan', 'A capital or loan entry. View only: the Director approves it.'],
    ] as const) {
      t.mailer.clear();
      const number = `JE-2026-09${notice === 'large_amount' ? '11' : '12'}`;
      const id = await deliver('ledger.entry.submitted', FINANCE, entry(number, { ownerNotice: notice }));
      await expectBell(id, {
        [DIRECTOR]: { type: 'approval_waiting', essential: true, link: '/approvals', title: `Journal entry ${number} needs your approval` },
        [OWNER]: { type: 'approval_waiting', essential: true, link: '/approvals', title: `For your information: entry ${number} is waiting for the Director`, body: words },
      });
      await expectMail(id, [DIRECTOR, OWNER]);
    }
  });

  it('R13 and R14 end to end: a real large entry made by Finance (the amount never reaches a notice or a mail)', async () => {
    t.mailer.clear();
    const number = await postEntry(t, { date: '2026-10-05', lines: pair('987654.32'), memo: 'Large fixture entry' });
    await deliverAll(t);
    const event = (await prisma.outboxEvent.findMany({ where: { type: 'ledger.entry.submitted' }, orderBy: { occurredAt: 'desc' } })).find((e) => (e.payload as { entryNumber: string }).entryNumber === number)!;
    expect(event.payload).toMatchObject({ source: 'manual', makerEmpId: FINANCE, requiredLevel: 2, ownerNotice: 'large_amount' });
    await expectBell(event.id, {
      [DIRECTOR]: { type: 'approval_waiting', essential: true, link: '/approvals', title: `Journal entry ${number} needs your approval` },
      [OWNER]: { type: 'approval_waiting', essential: true, link: '/approvals', title: `For your information: entry ${number} is waiting for the Director`, body: 'A large entry. View only: the Director approves it.' },
    });
    await expectMail(event.id, [DIRECTOR, OWNER]);
    const everything = JSON.stringify([...(await bellOf(event.id)).map((r) => [r.title, r.body, r.link]), ...t.mailer.sent]);
    expect(everything).not.toMatch(/987,?654/);
    expect(everything).not.toMatch(/PKR|Rs\.?\s?\d|\$\s?\d/);
  });

  it('R15 finance.period.close_requested asks the holder of finance.close_approve, not the person who asked', async () => {
    const id = await deliver('finance.period.close_requested', FINANCE, { month: '2026-10', byEmpId: FINANCE });
    await expectBell(id, { [DIRECTOR]: { type: 'approval_waiting', essential: true, link: '/approvals', title: 'Month close waiting: October 2026', body: 'Sana Malik asked to close October 2026. Waiting for your decision.' } });
    await expectMail(id, [DIRECTOR]);
  });

  it('R16 finance.period.reopened is one security alert for the Owner and one for the Director, never for the person who did it', async () => {
    const id = await deliver('finance.period.reopened', DIRECTOR, { month: '2026-10', byEmpId: DIRECTOR, reason: 'A supplier bill was missing.' });
    await expectBell(id, { [OWNER]: { type: 'security_alert', essential: true, link: '/finance/close', title: 'Finance month 2026-10 was reopened' } });
    await expectMail(id, [OWNER]);
    t.mailer.clear();
    const byOwner = await deliver('finance.period.reopened', OWNER, { month: '2026-09', byEmpId: OWNER, reason: 'Checked it myself.' });
    await expectBell(byOwner, { [DIRECTOR]: { type: 'security_alert', essential: true, link: '/finance/close' } }); // Module 14 also tells the Director
    await expectMail(byOwner, [DIRECTOR]);
  });

  it('R17 payroll.run.ready asks whoever approves what the preparer made, exactly once: the Director for Finance, the Owner for the Director', async () => {
    const finance = await deliver('payroll.run.ready', FINANCE, { runNumber: 'PR-2026-11', month: '2026-11', stage: 'prepared' });
    await expectBell(finance, { [DIRECTOR]: { type: 'payroll_ready', essential: true, link: '/payroll/runs/PR-2026-11', title: 'PR-2026-11 payroll is ready for your approval' } });
    await expectMail(finance, [DIRECTOR]);
    t.mailer.clear();
    const director = await deliver('payroll.run.ready', DIRECTOR, { runNumber: 'PR-2026-12', month: '2026-12', stage: 'reviewed' });
    await expectBell(director, { [OWNER]: { type: 'payroll_ready', essential: true, link: '/payroll/runs/PR-2026-12', title: 'PR-2026-12 payroll is ready for your approval' } });
    await expectMail(director, [OWNER]);
  });
});

// ------------------------------------------------------------------------------------------------------------ payslip and performance (R18 to R22)

describe('payslips (Module 14\'s R18) and performance (R19 to R22)', () => {
  it('R18 payslip.issued tells the employee exactly once; the title has no amount, mailed now', async () => {
    const id = await deliver('payslip.issued', 'system', { empId: DEV1, month: '2026-11' });
    const [row] = await expectBell(id, { [DEV1]: { type: 'payslip_available', essential: false, link: '/payroll/payslips', title: 'Your payslip for 2026-11 is available', body: '' } });
    expect(`${row.title} ${row.body ?? ''}`.replace(/2026-11/g, '')).not.toMatch(/PKR|\bRs\b|\$|\d/); // the month is the only number
    await expectMail(id, [DEV1]);
  });

  it('R19 scorecard.released tells the employee: no score; the older performance mailer keeps its mail', async () => {
    const id = await deliver('scorecard.released', CTO, { scorecardId: '2c3d4e5f-6a7b-4c8d-9e9f-a0b1c2d3e4f5', empId: DEV1, month: '2026-10', kind: 'standard', releasedBy: CTO, automatic: false, hasRemark: true });
    await expectBell(id, { [DEV1]: { type: 'scorecard_released', essential: false, link: '/performance', title: 'Your October 2026 scorecard is released', body: 'Open it to acknowledge and add a comment.' } });
    await expectMail(id, [], { [DEV1]: SENT_BY_PERFORMANCE });
    expect(mailedTo()).toEqual(['fahad@acevatech.com']);
  });

  it('R20 scorecard.drafted asks the reviewer ONCE a month, however many drafts: no score in the text', async () => {
    const draft = (empId: string, month: string) => ({ scorecardId: '2c3d4e5f-6a7b-4c8d-9e9f-a0b1c2d3e4f5', empId, month, kind: 'standard', reviewer: CTO, score: 71.5, taskCount: 12, smallSample: false });
    const first = await deliver('scorecard.drafted', 'system', draft(DEV1, '2026-10'));
    const [row] = await expectBell(first, { [CTO]: { type: 'approval_waiting', essential: true, link: '/approvals', title: 'Scorecards are waiting for your review', body: 'Draft scorecards for October 2026 are ready to release.' } });
    expect(row.dedupeKey).toBe('scorecard.drafts:2026-10:ACV-0004');
    expect(`${row.title} ${row.body}`).not.toMatch(/71/);
    await expectMail(first, [], { [CTO]: /^sent_by:scorecard\.monthly$/ }); // the monthly job sends its own digest mail
    const second = await deliver('scorecard.drafted', 'system', draft(DEV2, '2026-10'));
    expect(await bellOf(second)).toEqual([]);
    expect(await prisma.notification.count({ where: { recipientId: ids[CTO], dedupeKey: 'scorecard.drafts:2026-10:ACV-0004' } })).toBe(1);
    const nextMonth = await deliver('scorecard.drafted', 'system', draft(DEV1, '2026-11'));
    expect((await bellOf(nextMonth)).map((r) => r.dedupeKey)).toEqual(['scorecard.drafts:2026-11:ACV-0004']);
    expect(mailedTo()).toEqual([]);
  });

  it('R21 scorecard.dispute_raised asks the decider (essential); the older mailer mails them at once', async () => {
    const id = await deliver('scorecard.dispute_raised', DEV1, { disputeId: '3d4e5f6a-7b8c-4d9e-8fa0-b1c2d3e4f5a6', scorecardId: '2c3d4e5f-6a7b-4c8d-9e9f-a0b1c2d3e4f5', empId: DEV1, month: '2026-10', taskId: '5f0c7a1e-2b3d-4c5e-8f60-718293a4b5c6', taskNumber: 'TSK-0099', ratingAtRaise: 2, decider: CTO });
    await expectBell(id, { [CTO]: { type: 'approval_waiting', essential: true, link: '/approvals', title: 'A rating dispute is waiting for your decision', body: 'Fahad Khan disputed a rating on TSK-0099 (October 2026).' } });
    await expectMail(id, [], { [CTO]: SENT_BY_PERFORMANCE });
    expect(mailedTo()).toEqual(['omar@acevatech.com']);
  });

  it('R22 scorecard.dispute_decided tells the employee without a rating or a score', async () => {
    const id = await deliver('scorecard.dispute_decided', CTO, { disputeId: '3d4e5f6a-7b8c-4d9e-8fa0-b1c2d3e4f5a7', scorecardId: '2c3d4e5f-6a7b-4c8d-9e9f-a0b1c2d3e4f5', empId: DEV1, month: '2026-10', taskNumber: 'TSK-0099', decision: 'changed', decidedBy: CTO, ratingBefore: 2, ratingAfter: 4, scoreBefore: 71, scoreAfter: 75 });
    const [row] = await expectBell(id, { [DEV1]: { type: 'scorecard_released', essential: false, link: '/performance', title: 'Your rating dispute was accepted: the rating changed', body: 'Task TSK-0099, October 2026.' } });
    expect(`${row.title} ${row.body}`).not.toMatch(/\b(71|75)\b/);
    await expectMail(id, [], { [DEV1]: SENT_BY_PERFORMANCE });
    expect(mailedTo()).toEqual(['fahad@acevatech.com']);
  });
});

// ------------------------------------------------------------------------------------------------------------ security (R23 to R26)

describe('security: R23 to R26 (essential: always mailed; the CTO is told too)', () => {
  it('R23 activity.alert.raised tells the Director, the CTO and the Owner but not the person it is about; the Owner is mailed by the core', async () => {
    const alert = await prisma.securityAlert.create({
      data: { kind: 'new_device', rule: 'new_device', severity: 'medium', employeeId: ids[DEV3], occurredAt: t.clock.now(), details: 'Signed in on a device not used before: Chrome on Windows.', dedupeKey: `test-alert-${seq++}` },
    });
    const id = await deliver('activity.alert.raised', 'system', { alertId: alert.id, kind: 'new_device', severity: 'medium', empId: DEV3 });
    const want = { type: 'security_alert', essential: true, link: '/activity?tab=alerts', title: 'Security alert: Sign-in from a new device', body: 'Signed in on a device not used before: Chrome on Windows.' };
    await expectBell(id, { [DIRECTOR]: want, [CTO]: want, [OWNER]: want });
    // the older alert mail keeps sending to the Director and the CTO; Module 14 always emails a security alert, so the Owner gets one too
    const OLDER = /^sent_by:activity\.alert-mail$/;
    await expectMail(id, [OWNER], { [DIRECTOR]: OLDER, [CTO]: OLDER });
    expect(mailedTo()).toEqual(['bilal@acevatech.com', 'hamza@acevatech.com', 'omar@acevatech.com']); // each exactly once
    expect(mailBoxOf(DEV3)).toEqual([]);
  });

  it('R24 audit.integrity.checked with ok false alerts the Owner, the Director and the CTO ONCE per distinct break; ok true tells nobody', async () => {
    const failed = (brokenAtSeq: number, reason = 'hash_mismatch') => ({ ok: false, rows: 120, headSeq: 120, brokenAtSeq, reason });
    const id = await deliver('audit.integrity.checked', 'system', failed(57));
    const text = 'The audit log failed its check at row 57: a row was changed after it was written. Look into it today.';
    await expectBell(id, {
      [OWNER]: { type: 'security_alert', essential: true, link: '/audit', title: 'The audit log failed its integrity check', body: text },
      [DIRECTOR]: { type: 'security_alert', essential: true, link: '/audit', title: 'The audit log failed its integrity check', body: text },
      [CTO]: { type: 'security_alert', essential: true, link: '/', title: 'The audit log failed its integrity check', body: text }, // the CTO cannot open the audit log
    });
    await expectMail(id, [OWNER, DIRECTOR, CTO]);
    expect((await bellOf(id)).map((r) => r.dedupeKey).sort()).toEqual(['audit.chain:57:57:1:ACV-0001', 'audit.chain:57:57:1:ACV-0003', 'audit.chain:57:57:1:ACV-0004']);

    // the next nightly check finds the same break: no second alert, no second mail
    t.mailer.clear();
    const again = await deliver('audit.integrity.checked', 'system', { ...failed(57), newestBrokenAtSeq: 57, brokenRows: 1 });
    expect(await bellOf(again)).toEqual([]);
    expect(mailedTo()).toEqual([]);
    // a LATER change below the first break: the same first row, a newer one and one more. It is a new alert, bell and mail
    const later = { ...failed(57), newestBrokenAtSeq: 90, brokenRows: 2 };
    const wider = await deliver('audit.integrity.checked', 'system', later);
    expect((await bellOf(wider)).map((r) => r.to).sort()).toEqual([OWNER, DIRECTOR, CTO].sort());
    expect((await bellOf(wider))[0].body).toContain('2 places in the log do not match; the newest is at row 90.');
    await expectMail(wider, [OWNER, DIRECTOR, CTO]);
    t.mailer.clear();
    const widerAgain = await deliver('audit.integrity.checked', 'system', later);
    expect(await bellOf(widerAgain)).toEqual([]);
    expect(mailedTo()).toEqual([]);
    // a different break is a new alert
    const other = await deliver('audit.integrity.checked', 'system', failed(80, 'gap'));
    expect((await bellOf(other)).map((r) => r.to).sort()).toEqual([OWNER, DIRECTOR, CTO].sort());
    // a check that passed tells nobody
    t.mailer.clear();
    const fine = await deliver('audit.integrity.checked', 'system', { ok: true, rows: 130, headSeq: 130, brokenAtSeq: null, reason: null });
    expect(await bellOf(fine)).toEqual([]);
    expect(mailedTo()).toEqual([]);
  });

  it('R25 backup.completed with ok false alerts the CTO and the Director (not the Owner); ok true tells nobody', async () => {
    const id = await deliver('backup.completed', 'system', { kind: 'daily', ok: false, copiesKept: 12 });
    const want = { type: 'security_alert', essential: true, link: '/settings?section=backups', title: 'A backup failed', body: 'The daily backup did not finish. Check the backup status and run it again.' };
    await expectBell(id, { [CTO]: want, [DIRECTOR]: want });
    await expectMail(id, [CTO, DIRECTOR]);
    t.mailer.clear();
    const fine = await deliver('backup.completed', 'system', { kind: 'monthly', ok: true, copiesKept: 13 });
    expect(await bellOf(fine)).toEqual([]);
    expect(mailedTo()).toEqual([]);
  });

  it('R26 backup.restore_tested with ok false alerts the CTO and the Director, not the person who recorded it', async () => {
    const auto = await deliver('backup.restore_tested', 'system', { ok: false, byEmpId: null });
    const want = { type: 'security_alert', essential: true, link: '/settings?section=backups', title: 'A restore test failed', body: 'The latest copy did not pass the restore test. See Backups in settings.' };
    await expectBell(auto, { [CTO]: want, [DIRECTOR]: want });
    await expectMail(auto, [CTO, DIRECTOR]);
    t.mailer.clear();
    const byDirector = await deliver('backup.restore_tested', DIRECTOR, { ok: false, byEmpId: DIRECTOR });
    await expectBell(byDirector, { [CTO]: want });
    await expectMail(byDirector, [CTO]);
    t.mailer.clear();
    const fine = await deliver('backup.restore_tested', 'system', { ok: true, byEmpId: null });
    expect(await bellOf(fine)).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------------------ rules for every row

describe('stale events, replay and a mail server that fails', () => {
  const deliveriesOf = (eventId: string) => prisma.notificationDelivery.findMany({ where: { notification: { sourceEventId: eventId } } });

  it('an event older than 48 hours is skipped and counted as handled; one of 47 hours is still delivered', async () => {
    const old = await emit('ledger.entry.submitted', FINANCE, entry('JE-2026-0921'));
    t.clock.advance(49 * HOUR);
    await deliverAll(t);
    expect(await bellOf(old)).toEqual([]);
    expect(await deliveriesOf(old)).toEqual([]);
    expect(t.mailer.sent).toHaveLength(0);
    // handled: nobody retries it
    expect(await prisma.outboxConsumption.findUniqueOrThrow({ where: { consumer_eventId: { consumer: M12_NOTIFICATIONS_CONSUMER, eventId: old } } })).toMatchObject({ status: 'done', attempts: 1 });

    t.clock.reset();
    const recent = await emit('ledger.entry.submitted', FINANCE, entry('JE-2026-0922'));
    t.clock.advance(47 * HOUR);
    await deliverAll(t);
    expect(await bellOf(recent)).toHaveLength(1);
    expect(mailBoxOf(DIRECTOR)).toHaveLength(1);
  });

  it('replaying a delivered event (both readers) creates no notice, no delivery and no mail', async () => {
    const id = await deliver('attendance.correction.requested', DEV3, correctionAsked(DIRECTOR, DEV3, '2026-11-20'));
    const leave = await deliver('leave.requested', DEV3, { requestNumber: 'LV-2026-0203', empId: DEV3, approverEmpId: DIRECTOR, from: '2026-12-01', to: '2026-12-01' });
    const before = { rows: await prisma.notification.count(), deliveries: await prisma.notificationDelivery.count(), mails: t.mailer.sent.length };
    expect(before.mails).toBe(2);
    for (const event of [id, leave, id]) await replay(event);
    expect(await prisma.notification.count()).toBe(before.rows);
    expect(await prisma.notificationDelivery.count()).toBe(before.deliveries);
    expect(t.mailer.sent).toHaveLength(2);
    for (const event of [id, leave]) {
      expect(await prisma.notification.count({ where: { sourceEventId: event } })).toBe(1);
      expect((await deliveriesOf(event))[0]).toMatchObject({ status: 'sent', attempts: 1 });
    }
  });

  it('a mail server that is down: the notice is made, the mail is retried later and sent ONCE', async () => {
    t.mailer.failing = true;
    const id = await deliver('attendance.correction.requested', DEV3, correctionAsked(DIRECTOR, DEV3, '2026-11-19'));
    expect(await bellOf(id)).toHaveLength(1); // the bell never waits for the mail server
    expect(t.mailer.sent).toHaveLength(0);
    const [first] = await deliveriesOf(id);
    expect(first).toMatchObject({ status: 'pending', attempts: 1, sentAt: null });
    expect(first.note).toContain('Mail server unreachable');
    // the reader is done with the event: only the email waits
    expect(await prisma.outboxConsumption.findUniqueOrThrow({ where: { consumer_eventId: { consumer: M12_NOTIFICATIONS_CONSUMER, eventId: id } } })).toMatchObject({ status: 'done' });

    // the server comes back; the delivery worker tries again after its delay
    t.mailer.failing = false;
    await delivery.drain();
    expect(t.mailer.sent).toHaveLength(0); // too early: the retry is not due yet
    t.clock.advance(61_000);
    await delivery.drain();
    expect(mailBoxOf(DIRECTOR)).toHaveLength(1);
    const [second] = await deliveriesOf(id);
    expect(second).toMatchObject({ status: 'sent', attempts: 2, note: null });
    expect(second.sentAt).not.toBeNull();
    expect(await bellOf(id)).toHaveLength(1);
    // and a further redelivery (a crash before the event was recorded) sends nothing more
    await replay(id);
    expect(mailBoxOf(DIRECTOR)).toHaveLength(1);
  });

  it('one failing address does not stop the others, and only the failed one is retried', async () => {
    const send = t.mailer.send.bind(t.mailer);
    t.mailer.send = async (message) => {
      if (message.to === 'bilal@acevatech.com') throw new Error('Mailbox full');
      await send(message);
    };
    let a = '';
    let b = '';
    try {
      a = await emit('ledger.entry.submitted', FINANCE, entry('JE-2026-0923'));
      b = await emit('leave.decided', DIRECTOR, { requestNumber: 'LV-2026-0299', empId: DEV4, decision: 'approved', byEmpId: DIRECTOR, nextApproverEmpId: null });
      await deliverAll(t);
      expect(mailedTo()).toEqual(['danish@acevatech.com']); // the employee got theirs; the Director's failed
      expect((await deliveriesOf(a))[0]).toMatchObject({ status: 'pending', attempts: 1 });
      expect((await deliveriesOf(b))[0]).toMatchObject({ status: 'sent', attempts: 1 });
    } finally {
      t.mailer.send = send;
    }
    t.clock.advance(61_000);
    await delivery.drain();
    expect(mailedTo()).toEqual(['bilal@acevatech.com', 'danish@acevatech.com']); // each exactly once
  });
});

describe('who is told: people who left, people without an address, the essential types and the switches', () => {
  it('a person who has left gets nothing; a person without an official address gets the notice and no mail', async () => {
    // (both fixture people report to the Director, so they are not in the CTO's team that the daily summary counts)
    const gone = await createEmployee(prisma, { name: 'Left Tester', officialEmail: 'left.tester@acevatech.com', reportsToEmpId: DIRECTOR });
    await prisma.employee.update({ where: { id: gone.id }, data: { status: 'left', lastWorkingDay: new Date('2026-11-01') } });
    // one event of each reader
    const left = await deliver('leave.decided', DIRECTOR, { requestNumber: 'LV-2026-0301', empId: gone.empId, decision: 'approved', byEmpId: DIRECTOR, nextApproverEmpId: null });
    const leftApprover = await deliver('attendance.correction.requested', DEV3, correctionAsked(gone.empId, DEV3, '2026-11-18'));
    expect(await prisma.notification.count({ where: { sourceEventId: { in: [left, leftApprover] } } })).toBe(0);
    expect(await prisma.notificationDelivery.count({ where: { notification: { recipientId: gone.id } } })).toBe(0);

    const nobody = await createEmployee(prisma, { name: 'No Address Tester', officialEmail: null, reportsToEmpId: DIRECTOR });
    t.mailer.clear();
    const answer = await deliver('leave.decided', DIRECTOR, { requestNumber: 'LV-2026-0302', empId: nobody.empId, decision: 'approved', byEmpId: DIRECTOR, nextApproverEmpId: null });
    const asked = await deliver('attendance.correction.requested', DEV3, correctionAsked(nobody.empId, DEV3, '2026-11-17'));
    for (const event of [answer, asked]) {
      const rows = await prisma.notification.findMany({ where: { sourceEventId: event }, include: { deliveries: true } });
      expect(rows).toHaveLength(1);
      expect(rows[0].recipientId).toBe(nobody.id);
      expect(rows[0].deliveries.map((d) => [d.status, d.note])).toEqual([['skipped', 'no_email']]);
    }
    expect(t.mailer.sent).toHaveLength(0);
  });

  it('the essential types are mailed even when the person switched every other mail off; the others are not', async () => {
    const off = notificationTypeSchema.options.filter((type) => !(ESSENTIAL_NOTIFICATION_TYPES as readonly string[]).includes(type));
    await setChoices(ids[DEV3], off, true);
    // essential: an approval waiting for the person (Module 12's) and a leave request (Module 14's)
    const approval = await deliver('attendance.correction.requested', DEV4, correctionAsked(DEV3, DEV4));
    await expectBell(approval, { [DEV3]: { type: 'approval_waiting', essential: true, link: '/approvals' } });
    await expectMail(approval, [DEV3]);
    const leave = await deliver('leave.requested', DEV4, { requestNumber: 'LV-2026-0310', empId: DEV4, approverEmpId: DEV3, from: '2026-12-01', to: '2026-12-01' });
    await expectBell(leave, { [DEV3]: { type: 'leave_requested', essential: true, link: '/approvals' } });
    await expectMail(leave, [DEV3]);
    // not essential: the answer to their own leave, a payslip, an overdue task
    const answer = await deliver('leave.decided', DIRECTOR, { requestNumber: 'LV-2026-0311', empId: DEV3, decision: 'approved', byEmpId: DIRECTOR, nextApproverEmpId: null });
    await expectBell(answer, { [DEV3]: { type: 'leave_answered', essential: false, link: '/leave' } });
    await expectMail(answer, [], { [DEV3]: /^turned_off$/ });
    const payslip = await deliver('payslip.issued', 'system', { empId: DEV3, month: '2026-11' });
    expect(await bellOf(payslip)).toHaveLength(1); // the bell notice is always made
    await expectMail(payslip, [], { [DEV3]: /^turned_off$/ });
    expect(mailBoxOf(DEV3)).toHaveLength(2);
  });

  it('only a manager waits for the summary: a developer with it on (the default) still gets single mails; a manager with it off does too', async () => {
    // a developer, first without a saved choice (the summary switch reads on), then with it saved on
    const byDefault = await deliver('payslip.issued', 'system', { empId: DEV1, month: '2026-09' });
    await expectMail(byDefault, [DEV1]);
    await setChoices(ids[DEV1], [], true);
    const saved = await deliver('payslip.issued', 'system', { empId: DEV1, month: '2026-10' });
    await expectMail(saved, [DEV1]);
    // a manager waits by default ... (another month: a payslip title is the same for everybody in one month)
    const held = await deliver('payslip.issued', 'system', { empId: CTO, month: '2026-08' });
    await expectMail(held, [], { [CTO]: HELD });
    // ... and gets the single mail at once after turning the summary off
    await setChoices(ids[CTO], [], false);
    const cto = await deliver('leave.decided', DIRECTOR, { requestNumber: 'LV-2026-0320', empId: CTO, decision: 'approved', byEmpId: DIRECTOR, nextApproverEmpId: null });
    await expectMail(cto, [CTO]);
  });

  it('a manager\'s notice from billing, chat or sales is mailed at once: only the routine notices of Modules 1 to 12 wait', async () => {
    await delivery.drain();
    for (const type of ['invoice_overdue', 'renewal_due', 'message_mention', 'announcement', 'meeting_invited', 'sales_tool_problem', 'sales_commission_decided'] as const) {
      expect(await writeNotice(ids[DIRECTOR], { type, dedupeKey: `at-once:${type}` }), type).toBe(true);
      const row = await prisma.notification.findFirstOrThrow({ where: { recipientId: ids[DIRECTOR], dedupeKey: `at-once:${type}` }, include: { deliveries: true } });
      expect(row.deliveries.map((d) => [d.status, d.note]), type).toEqual([['pending', null]]);
    }
    await delivery.drain();
    expect(mailBoxOf(DIRECTOR)).toHaveLength(7);
  });

  it('the older mailers (tasks.mail, performance.mail) respect the same choices and never skip an essential one', async () => {
    await setChoices(ids[DEV2], ['task_assigned'], false);
    const task = await makeTask();
    t.mailer.clear();
    const off = await deliver('task.created', CTO, created(task, DEV2, CTO));
    await expectBell(off, { [DEV2]: { type: 'task_assigned', essential: false, link: '/tasks' } }); // the bell notice is made
    await expectMail(off, [], { [DEV2]: /^turned_off$/ });
    expect(mailBoxOf(DEV2)).toEqual([]); // the task mail was switched off
    // other kinds of task mail still reach the person
    await deliver('task.status_changed', CTO, statusChange(task, 'approved'));
    expect(mailBoxOf(DEV2)).toHaveLength(1);
    // the summary of a developer changes nothing: they are not a manager
    await setChoices(ids[DEV2], ['task_assigned'], true);
    t.mailer.clear();
    await deliver('task.status_changed', CTO, statusChange(task, 'rework', 'Again.'));
    expect(mailBoxOf(DEV2)).toHaveLength(1);
    // a manager who reads the summary: nothing routine is mailed now, the notice waits
    const ctos = await makeTask({ assigneeId: ids[CTO], assignedById: ids[DIRECTOR] });
    t.mailer.clear();
    const waits = await deliver('task.status_changed', DIRECTOR, statusChange(ctos, 'rework', 'Again.', CTO, DIRECTOR));
    await expectMail(waits, [], { [CTO]: HELD });
    expect(mailBoxOf(CTO)).toEqual([]);
    // an essential mail (a review waiting) goes to the CTO although the CTO reads the summary
    t.mailer.clear();
    await deliver('task.status_changed', DEV2, statusChange(task, 'submitted'));
    expect(mailBoxOf(CTO)).toHaveLength(1);
    // performance mail: a scorecard released is not essential, a dispute waiting is
    await setChoices(ids[DEV1], ['scorecard_released'], false);
    t.mailer.clear();
    const released = await deliver('scorecard.released', CTO, { scorecardId: '2c3d4e5f-6a7b-4c8d-9e9f-a0b1c2d3e4f6', empId: DEV1, month: '2026-09', kind: 'standard', releasedBy: CTO, automatic: false, hasRemark: false });
    await expectMail(released, [], { [DEV1]: /^turned_off$/ });
    expect(mailBoxOf(DEV1)).toEqual([]);
    await deliver('scorecard.dispute_raised', DEV1, { disputeId: '3d4e5f6a-7b8c-4d9e-8fa0-b1c2d3e4f5a8', scorecardId: '2c3d4e5f-6a7b-4c8d-9e9f-a0b1c2d3e4f6', empId: DEV1, month: '2026-09', taskId: '5f0c7a1e-2b3d-4c5e-8f60-718293a4b5c7', taskNumber: 'TSK-0098', ratingAtRaise: 3, decider: CTO });
    expect(mailBoxOf(CTO)).toHaveLength(1); // the dispute waiting is essential: sent at once although the CTO reads the summary
  });

  it('no notice and no mail of the core contains an amount, a salary figure or an internal id', async () => {
    const rows = await prisma.notification.findMany();
    expect(rows.length).toBeGreaterThan(40);
    // The mails of the notification core: subject "[Aceva] <title>". (The older task, performance and alert mailers keep their own
    // wording, which links to the task by its id: they are not the core's.)
    const mine = archive.filter((m) => m.subject.startsWith('[Aceva] '));
    expect(mine.length).toBeGreaterThan(20);
    const texts = [...rows.map((r) => `${r.title}\n${r.body ?? ''}\n${r.link ?? ''}`), ...mine.map((m) => `${m.subject}\n${m.text}`)];
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
    // a currency word or sign, a figure with thousands separators, or a figure with cents (an address such as 10.12.1.3 is not one)
    const money = /PKR|USD|Rs\.?\s?\d|\$\s?\d|\b\d{1,3}(,\d{3})+(\.\d+)?\b|(?<![\d.])\d+\.\d{2}(?![\d.])/i;
    for (const text of texts) {
      expect(text).not.toMatch(uuid);
      expect(text).not.toMatch(money);
    }
    // the mails are plain text, and their only links lead into the app
    const appOrigin = new URL(process.env.APP_URL ?? 'http://localhost:3000').origin;
    for (const mail of mine) {
      expect(mail.html).toBeUndefined();
      for (const [url] of mail.text.matchAll(/[a-z]+:\/\/\S+/gi)) expect(url.startsWith(`${appOrigin}/`), url).toBe(true);
    }
    // every stored link is a path inside the app
    for (const row of rows) if (row.link) expect(row.link).toMatch(/^\/[A-Za-z0-9/_?=&%.#-]*$/);
  });
});

// ------------------------------------------------------------------------------------------------------------ the daily summary

describe('the daily summary (08:30 Pakistan time, Monday to Friday)', () => {
  const sha = (text: string) => createHash('sha256').update(text).digest('hex');
  const WED = '2026-09-09';
  const summaryMails = () => t.mailer.sent.filter((m) => m.subject.startsWith('[Aceva] Daily summary'));
  /** The summary notices of one day: whose they are and what happened to their mail. */
  const summaryNotices = async (day: string) =>
    (await prisma.notification.findMany({ where: { type: 'daily_summary', dedupeKey: { endsWith: `:${day}` } }, include: { deliveries: true }, orderBy: { dedupeKey: 'asc' } })).map((n) => ({ key: n.dedupeKey, to: empOf[n.recipientId] ?? n.recipientId, mail: n.deliveries.map((d) => `${d.status}:${d.attempts}`).join(','), title: n.title, link: n.link, essential: n.essential, body: n.body }));
  const MANAGER_MAILS = ['bilal@acevatech.com', 'hamza@acevatech.com', 'omar@acevatech.com'];

  it('is armed only when background work is on, and then makes today\'s and the next weekday\'s job once', async () => {
    expect(await prisma.scheduledJob.count({ where: { type: DAILY_SUMMARY_JOB } })).toBe(0); // OUTBOX_DISPATCH_INTERVAL_MS is 0 in tests
    t.clock.set(new Date('2026-09-08T02:00:00.000Z')); // Tuesday 07:00 in Pakistan
    expect(await summary.ensureScheduled()).toBe(1); // before 08:30, today's is also "the next": one job
    expect(await summary.ensureScheduled()).toBe(0);
    const job = await prisma.scheduledJob.findFirstOrThrow({ where: { type: DAILY_SUMMARY_JOB } });
    expect(job).toMatchObject({ dedupeKey: 'notifications.daily_summary:2026-09-08', payload: { day: '2026-09-08' } });
    expect(job.runAt.toISOString()).toBe('2026-09-08T03:30:00.000Z'); // 08:30 in Pakistan
    t.clock.set(new Date('2026-09-08T05:00:00.000Z')); // 10:00: today's is caught up, tomorrow's is armed
    expect(await summary.ensureScheduled()).toBe(1);
    expect((await prisma.scheduledJob.findMany({ where: { type: DAILY_SUMMARY_JOB }, orderBy: { runAt: 'asc' } })).map((j) => j.dedupeKey)).toEqual(['notifications.daily_summary:2026-09-08', 'notifications.daily_summary:2026-09-09']);
    await prisma.scheduledJob.deleteMany({ where: { type: DAILY_SUMMARY_JOB } });
  });

  it('one summary each to the Owner, the Director and the CTO: counts only, the notices that waited, the system lines and the Owner\'s anchor', async () => {
    // --- what the summary will count (everything inside the window: Tuesday 08:30 to Wednesday 08:30, Pakistan time)
    t.clock.set(new Date('2026-09-08T09:00:00.000Z'));
    const review = await makeTask({ assigneeId: ids[DEV2], assignedById: ids[CTO], status: 'submitted' });
    const late = await makeTask({ assigneeId: ids[DEV1], assignedById: ids[CTO], status: 'in_progress', startDate: new Date('2026-08-20T04:00:00.000Z'), deadline: new Date('2026-09-04T12:00:00.000Z') });
    expect([review.status, late.status]).toEqual(['submitted', 'in_progress']);
    // Tuesday: one of the CTO's five people was present, one on approved leave, three absent
    const team = await prisma.reportingClosure.count({ where: { ancestorId: ids[CTO], depth: { gt: 0 } } });
    expect(team).toBe(5);
    await prisma.attendanceRecord.create({ data: { employeeId: ids[DEV1], workDate: new Date('2026-09-08T00:00:00.000Z'), checkInAt: new Date('2026-09-08T04:05:00.000Z') } });
    const leaveType = await prisma.leaveType.findFirstOrThrow({ where: { key: 'casual' } });
    await prisma.leaveRequest.create({ data: { employeeId: ids[DEV2], leaveTypeId: leaveType.id, fromDate: new Date('2026-09-08T00:00:00.000Z'), toDate: new Date('2026-09-08T00:00:00.000Z'), days: '1', reason: 'Fixture', status: 'approved' } });
    // two answers and a payslip for the CTO, a payslip for the Director, a leave request for the Director (essential: never counted),
    // and an invoice notice for the CTO (not a routine notice of Modules 1 to 12: mailed at once, never counted)
    await deliver('leave.decided', DIRECTOR, { requestNumber: 'LV-2026-0401', empId: CTO, decision: 'approved', byEmpId: DIRECTOR, nextApproverEmpId: null });
    await deliver('leave.decided', DIRECTOR, { requestNumber: 'LV-2026-0402', empId: CTO, decision: 'rejected', byEmpId: DIRECTOR, nextApproverEmpId: null });
    await deliver('payslip.issued', 'system', { empId: CTO, month: '2026-10' });
    await deliver('payslip.issued', 'system', { empId: DIRECTOR, month: '2026-10' });
    await deliver('leave.requested', DEV3, { requestNumber: 'LV-2026-0403', empId: DEV3, approverEmpId: DIRECTOR, from: '2026-12-01', to: '2026-12-01' });
    await writeNotice(ids[CTO], { type: 'invoice_overdue', dedupeKey: 'summary-test:invoice' });
    // the audit log's last check (a real one, made by the audit module's chain service) and the backups
    const chain = t.app.get(AuditChainService);
    await chain.chainPending();
    expect((await chain.verify('manual')).ok).toBe(true);
    const run = await prisma.backupRun.create({
      data: { trigger: 'scheduled', status: 'succeeded', target: 'local', startedAt: new Date('2026-09-08T21:00:00.000Z'), finishedAt: new Date('2026-09-08T21:05:00.000Z'), dbRef: 'daily/db-1', dbSha256: sha('db'), keyId: 'key-1', dedupeKey: 'backup.nightly:2026-09-09' },
    });
    await prisma.backupRestoreTest.create({ data: { runId: run.id, kind: 'automatic', ok: true, note: 'Automatic check passed', checks: { decrypt: true }, testedAt: new Date('2026-09-08T22:00:00.000Z') } });
    const openAlerts = await prisma.securityAlert.count({ where: { check: null } });
    expect(openAlerts).toBeGreaterThan(0);

    // --- 08:31 on Wednesday: the summary runs
    t.clock.set(new Date('2026-09-09T03:31:00.000Z'));
    await deliverAll(t);
    t.mailer.clear();
    const result = await summary.run(WED);
    expect(result).toEqual({ day: WED, due: 3, sent: 3, skipped: 0 });
    // the summary is a notice (in the bell) whose email is queued like every other
    expect((await summaryNotices(WED)).map((n) => [n.key, n.mail])).toEqual([
      ['summary:ACV-0001:2026-09-09', 'pending:0'],
      ['summary:ACV-0003:2026-09-09', 'pending:0'],
      ['summary:ACV-0004:2026-09-09', 'pending:0'],
    ]);
    await delivery.drain();
    expect(summaryMails().map((m) => m.to).sort()).toEqual(MANAGER_MAILS);
    expect(t.mailer.sent).toHaveLength(3); // nobody else: Finance, Sales and the developers are not managers
    for (const mail of summaryMails()) expect(mail.subject).toBe('[Aceva] Daily summary: Wednesday 9 Sep 2026');
    for (const notice of await summaryNotices(WED)) expect(notice).toMatchObject({ title: 'Daily summary: Wednesday 9 Sep 2026', link: '/', essential: false, mail: 'sent:1' });

    const cto = summaryMails().find((m) => m.to === 'omar@acevatech.com')!;
    expect(cto.text).toContain('1 task review');
    expect(cto.text).toContain('1 overdue task');
    expect(cto.text).toContain('3 people not checked in: yesterday, by 08:30');
    expect(cto.text).toMatch(/Leave answers: 2/);
    expect(cto.text).toMatch(/Payslips: 1/);
    expect(cto.text).not.toMatch(/Approvals waiting|Leave requests|Overdue invoices/); // essential and other modules' notices are never "left for the summary"
    expect(cto.text).toContain(`${openAlerts} open security alert`);
    expect(cto.text).toContain('Audit log: no change found');
    expect(cto.text).toContain('Last backup succeeded');
    expect(cto.text).toContain('Last restore test passed');
    // the bell shows the same text, with its lines
    expect(cto.text).toContain((await summaryNotices(WED)).find((n) => n.to === CTO)!.body!);

    // the anchor line is the Owner's: the newest chained row (its number and hash) and how many rows are chained
    const head = await chain.currentHead();
    const chained = await prisma.auditChainRow.count();
    expect(head.headSeq).toBe(chained);
    expect(head.headHash).toMatch(/^[0-9a-f]{64}$/);
    expect(cto.text).not.toContain(head.headHash!);

    const director = summaryMails().find((m) => m.to === 'bilal@acevatech.com')!;
    expect(director.text).toMatch(/Payslips: 1/);
    expect(director.text).not.toMatch(/Leave answers/);
    expect(director.text).not.toContain(head.headHash!);

    const owner = summaryMails().find((m) => m.to === 'hamza@acevatech.com')!;
    expect(owner.text).toContain('AUDIT LOG ANCHOR');
    expect(owner.text).toContain(`row ${head.headSeq} of ${chained} ${chained === 1 ? 'row' : 'rows'}, hash ${head.headHash}`);

    // counts only: no names, no amounts, no internal ids, no task titles
    for (const mail of summaryMails()) {
      expect(`${mail.subject}\n${mail.text}`).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
      expect(mail.text).not.toMatch(/Fix login bug|Fahad|Mariam|Ali Raza|PKR/);
    }

    // --- once per person and day: a second run makes and sends nothing more
    t.mailer.clear();
    expect(await summary.run(WED)).toEqual({ day: WED, due: 3, sent: 0, skipped: 3 });
    await delivery.drain();
    expect(t.mailer.sent).toHaveLength(0);
    expect((await summaryNotices(WED)).map((n) => [n.key, n.mail])).toEqual([
      ['summary:ACV-0001:2026-09-09', 'sent:1'],
      ['summary:ACV-0003:2026-09-09', 'sent:1'],
      ['summary:ACV-0004:2026-09-09', 'sent:1'],
    ]);
  });

  it('a manager who turned the summary off gets none; a manager with it on gets theirs; nobody else; nothing to say means nothing; no weekend summary', async () => {
    const THU = '2026-09-10';
    // two fixture managers (they report to the Director, so they are nobody's team in the counts above) and a developer with it on
    const reader = await createManager('Digest Reader', 'digest.reader@acevatech.com');
    const quiet = await createManager('Quiet Reader', 'quiet.reader@acevatech.com');
    await setChoices(ids[DIRECTOR], [], false);
    await setChoices(reader.id, [], true);
    await setChoices(ids[DEV1], [], true);
    empOf[reader.id] = reader.empId;
    empOf[quiet.id] = quiet.empId;
    // a payslip for the first one in the Thursday window (Wednesday 08:30 to Thursday 08:30): left to the summary
    t.clock.set(new Date('2026-09-09T09:00:00.000Z'));
    await deliver('payslip.issued', 'system', { empId: reader.empId, month: '2026-08' });
    expect(t.mailer.sent.filter((m) => m.to === 'digest.reader@acevatech.com')).toEqual([]);
    t.clock.set(new Date('2026-09-10T03:31:00.000Z'));
    await deliverAll(t);
    t.mailer.clear();
    const result = await summary.run(THU);
    await delivery.drain();
    expect(result.due).toBe(4); // the Owner, the CTO and the two fixture managers (the Director turned it off; the developer is not one)
    expect(summaryMails().map((m) => m.to).sort()).toEqual(['digest.reader@acevatech.com', 'hamza@acevatech.com', 'omar@acevatech.com']);
    expect(mailBoxOf(DIRECTOR)).toEqual([]);
    expect(mailBoxOf(DEV1)).toEqual([]);
    const readerMail = summaryMails().find((m) => m.to === 'digest.reader@acevatech.com')!;
    expect(readerMail.text).toMatch(/Payslips: 1/);
    expect(readerMail.text).not.toMatch(/AUDIT LOG ANCHOR|Audit log|Last backup|open security alert|absence|overdue/); // a person without those rights sees none of the system lines
    // nothing to say: no notice and no mail, also on a second run
    expect(result).toMatchObject({ sent: 3, skipped: 1 });
    for (let run = 0; run < 2; run++) {
      expect(await prisma.notification.count({ where: { recipientId: quiet.id } })).toBe(0);
      expect(t.mailer.sent.filter((m) => m.to === 'quiet.reader@acevatech.com')).toEqual([]);
      expect(await summary.run(THU)).toMatchObject({ due: 4, sent: 0, skipped: 4 });
      await delivery.drain();
    }
    expect(await prisma.notification.count({ where: { type: 'daily_summary', recipientId: { in: [ids[DIRECTOR], ids[DEV1]] }, dedupeKey: { endsWith: `:${THU}` } } })).toBe(0);
    // Saturday and Sunday: nothing
    t.mailer.clear();
    expect(await summary.run('2026-09-12')).toMatchObject({ due: 0, sent: 0 });
    expect(await summary.run('2026-09-13')).toMatchObject({ sent: 0 });
    await delivery.drain();
    expect(t.mailer.sent).toHaveLength(0);
    // the fixture managers stop being managers, so the next tests count the three again
    await prisma.employeeDuty.updateMany({ where: { employeeId: { in: [reader.id, quiet.id] } }, data: { endedAt: t.clock.now() } });
  });

  it('a summary that cannot be made makes the run throw, and the retry makes only the missing ones; then the mail goes once', async () => {
    const FRI = '2026-09-11';
    t.clock.set(new Date('2026-09-11T03:31:00.000Z'));
    await deliverAll(t);
    t.mailer.clear();
    const core = t.app.get(NotificationService);
    const create = core.create.bind(core);
    const spy = vi.spyOn(core, 'create').mockImplementation(async (tx, n) => {
      if (n.recipientId === ids[DIRECTOR] && n.type === 'daily_summary') throw new Error('Database hiccup');
      return create(tx, n);
    });
    try {
      await expect(summary.run(FRI)).rejects.toThrow(/Daily summary for 2026-09-11 not complete \(ACV-0003: Database hiccup\)/);
    } finally {
      spy.mockRestore();
    }
    expect((await summaryNotices(FRI)).map((n) => n.to)).toEqual([OWNER, CTO]);
    expect(await summary.run(FRI)).toEqual({ day: FRI, due: 3, sent: 1, skipped: 2 });
    // a mail server that is down: the delivery worker retries, and each summary goes exactly once
    t.mailer.failing = true;
    expect(await delivery.drain()).toMatchObject({ retrying: 3, sent: 0 });
    expect(t.mailer.sent).toHaveLength(0);
    expect((await summaryNotices(FRI)).map((n) => n.mail)).toEqual(['pending:1', 'pending:1', 'pending:1']);
    t.mailer.failing = false;
    t.clock.advance(61_000);
    expect(await delivery.drain()).toMatchObject({ sent: 3 });
    expect(summaryMails().map((m) => m.to).sort()).toEqual(MANAGER_MAILS); // each exactly once
    expect((await summaryNotices(FRI)).map((n) => n.mail)).toEqual(['sent:2', 'sent:2', 'sent:2']);
    t.mailer.clear();
    await summary.run(FRI); // and a third run makes and sends nothing
    await delivery.drain();
    expect(t.mailer.sent).toHaveLength(0);
  });

  it('with the company switch for notification emails off, the summary waits like other mail and goes once it is on again', async () => {
    const TUE = '2026-09-15';
    t.clock.set(new Date('2026-09-15T03:31:00.000Z'));
    await deliverAll(t);
    t.mailer.clear();
    await prisma.moduleSetting.upsert({ where: { module: 'notifications' }, update: { value: { emailEnabled: false } }, create: { module: 'notifications', value: { emailEnabled: false } } });
    try {
      expect(await summary.run(TUE)).toMatchObject({ sent: 3 });
      expect(await delivery.drain()).toMatchObject({ sent: 0, held: 3 });
      expect(t.mailer.sent).toHaveLength(0);
    } finally {
      await prisma.moduleSetting.update({ where: { module: 'notifications' }, data: { value: { emailEnabled: true } } });
    }
    expect(await delivery.drain()).toMatchObject({ sent: 3, held: 0 });
    expect(summaryMails().map((m) => m.to).sort()).toEqual(MANAGER_MAILS);
  });

  it('runs as the registered job `notifications.daily_summary` on the one JobRunner', async () => {
    const MON = '2026-09-14';
    await prisma.scheduledJob.deleteMany({ where: { status: 'pending' } });
    await jobs.scheduleOnce(DAILY_SUMMARY_JOB, summaryJobKey(MON), new Date('2026-09-14T03:30:00.000Z'), { day: MON }, null);
    t.clock.set(new Date('2026-09-14T03:31:00.000Z'));
    await deliverAll(t);
    t.mailer.clear();
    await jobs.tick();
    const job = await prisma.scheduledJob.findUniqueOrThrow({ where: { dedupeKey: summaryJobKey(MON) } });
    expect(job.status).toBe('succeeded');
    await delivery.drain();
    expect(summaryMails().map((m) => m.to).sort()).toEqual(MANAGER_MAILS); // the defaults: the Owner, the Director and the CTO
    expect(summaryMails()[0].subject).toBe('[Aceva] Daily summary: Monday 14 Sep 2026');
    // the same job again (re-armed by hand) makes and sends nothing more
    t.mailer.clear();
    await jobs.schedule(DAILY_SUMMARY_JOB, summaryJobKey(MON), new Date('2026-09-14T03:30:00.000Z'), { day: MON }, null);
    await jobs.tick();
    await delivery.drain();
    expect(t.mailer.sent).toHaveLength(0);
  });
});
