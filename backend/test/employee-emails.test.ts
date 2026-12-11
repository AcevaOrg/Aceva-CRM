import { EMPLOYEE_EMAIL_TYPES, notificationTypeSchema, type NotificationType } from '@aceva/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { NotificationDeliveryService } from '../src/notifications/notification-delivery.service';
import { NotificationPrefsService } from '../src/notifications/notification-prefs.service';
import { NotificationService } from '../src/notifications/notification.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp, type TestApp } from './helpers/app';
import { createTestPrisma } from './helpers/prisma';
import { resetTestDatabase } from './helpers/reset-db';

/**
 * Who is emailed what. An employee is emailed only about a newly assigned task, the answer to an attendance correction,
 * a meeting (invitation or cancellation) and an announcement; every other notice reaches them in the app only. The Owner,
 * the Director and the CTO are emailed every kind. Both ways a mail leaves are checked: the notification core, and the
 * question the older task and performance mailers ask before they send (`sendsNow`).
 */
const OWNER = 'ACV-0001';
const DIRECTOR = 'ACV-0003';
const CTO = 'ACV-0004';
const DEVELOPER = 'ACV-0006';
const SALES = 'ACV-0009';
const FINANCE = 'ACV-0010';
const API = '/api/v1';
const WANTED: NotificationType[] = ['announcement', 'correction_answered', 'meeting_cancelled', 'meeting_invited', 'task_assigned'];

let t: TestApp;
let prisma: PrismaClient;
const people: Record<string, { id: string; email: string }> = {};
let counter = 0;

beforeAll(async () => {
  prisma = createTestPrisma();
  t = await createTestApp();
  await t.signInAll();
  for (const e of await prisma.employee.findMany({ select: { id: true, empId: true, officialEmail: true } })) people[e.empId] = { id: e.id, email: e.officialEmail ?? '' };
}, 180000);

beforeEach(async () => {
  await prisma.notificationPreference.deleteMany();
  await t.app.get(NotificationDeliveryService).drain(); // whatever was waiting
  t.mailer.clear();
});

afterAll(async () => {
  await t.close();
  await prisma.$disconnect();
  await resetTestDatabase();
}, 120000);

/** One notice of this type to this person, as a module writes it. The title is the type, so the mails can be told apart. */
async function notify(empId: string, type: NotificationType): Promise<string> {
  const dedupeKey = `employee-emails:${counter++}`;
  await t.app.get(PrismaService).$transaction((tx) => t.app.get(NotificationService).create(tx, { recipientId: people[empId].id, type, title: type, link: '/notifications', dedupeKey }));
  return dedupeKey;
}

/** The types that were really emailed to this person, after one of every type was written for them. */
async function emailedOfEveryType(empId: string): Promise<string[]> {
  for (const type of notificationTypeSchema.options) await notify(empId, type);
  await t.app.get(NotificationDeliveryService).drain();
  return t.mailer.sent.filter((m) => m.to === people[empId].email).map((m) => m.subject.replace('[Aceva] ', '')).sort();
}

describe('the notification emails', () => {
  it('the list for employees is exactly: assigned task, attendance approval, meetings, announcements', () => {
    expect([...EMPLOYEE_EMAIL_TYPES].sort()).toEqual(WANTED);
  });

  it.each([
    ['a developer', DEVELOPER],
    ['a sales person', SALES],
    ['the finance person (the Finance duty does not make a manager)', FINANCE],
  ])('%s is emailed only those, while every notice still shows in the app', async (_who, empId) => {
    const before = await prisma.notification.count({ where: { recipientId: people[empId].id } });
    expect(await emailedOfEveryType(empId)).toEqual(WANTED);
    expect(await prisma.notification.count({ where: { recipientId: people[empId].id } })).toBe(before + notificationTypeSchema.options.length);
    const shown = (await t.as(empId).get(`${API}/notifications`).expect(200)).body as Array<{ type: string }>;
    expect(new Set(shown.map((n) => n.type))).toEqual(new Set(notificationTypeSchema.options));
  });

  it.each([
    ['the Owner', OWNER],
    ['the Director', DIRECTOR],
    ['the CTO', CTO],
  ])('%s is emailed every kind, as before', async (_who, empId) => {
    expect(await emailedOfEveryType(empId)).toEqual([...notificationTypeSchema.options].sort());
  });

  it('the record says why an email was not sent', async () => {
    const dedupeKey = await notify(DEVELOPER, 'payslip_available');
    const row = await prisma.notification.findFirstOrThrow({ where: { dedupeKey }, include: { deliveries: true } });
    expect(row.deliveries.map((d) => [d.status, d.note])).toEqual([['skipped', 'app_only']]);
  });

  it('an employee can still switch one of their kinds off', async () => {
    await t.as(DEVELOPER).patch(`${API}/notifications/prefs`).send({ email: { announcement: false }, dailySummary: true }).expect(200);
    await notify(DEVELOPER, 'announcement');
    await notify(DEVELOPER, 'meeting_invited');
    await t.app.get(NotificationDeliveryService).drain();
    expect(t.mailer.sent.filter((m) => m.to === people[DEVELOPER].email).map((m) => m.subject)).toEqual(['[Aceva] meeting_invited']);
  });
});

describe('the question the task and performance mailers ask', () => {
  it('an employee: yes for an assigned task, no for every other kind of theirs, approvals included', async () => {
    const prefs = t.app.get(NotificationPrefsService);
    expect(await prefs.sendsNow(DEVELOPER, 'task_assigned')).toBe(true);
    for (const type of ['task_due_soon', 'task_overdue', 'task_reviewed', 'extension_answered', 'extension_requested', 'approval_waiting', 'message_mention', 'scorecard_released'] as const) {
      expect(await prefs.sendsNow(DEVELOPER, type), type).toBe(false);
    }
  });

  it('a manager: an approval is sent at once', async () => {
    const prefs = t.app.get(NotificationPrefsService);
    for (const empId of [DIRECTOR, CTO]) expect(await prefs.sendsNow(empId, 'approval_waiting'), empId).toBe(true);
  });
});
